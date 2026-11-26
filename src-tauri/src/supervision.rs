use crate::{common as c, error::{AppError, AppResult}, lifecycle};
use chrono::{Duration, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::ErrorKind, path::{Component, Path, PathBuf}};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectKey { project_id: String }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathKey { project_id: String, id: String }

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PathInput {
    project_id: String,
    request_id: String,
    id: Option<String>,
    expected_revision: Option<i64>,
    label: String,
    path: String,
}

/// 从同一数据库视图生成项目提醒，不更新任何业务状态。
fn reminders(conn: &Connection, project: &Value) -> AppResult<Vec<Value>> {
    let id = project["id"].as_str().unwrap_or_default();
    let phases = c::all(conn, "SELECT * FROM project_phases WHERE project_id=?1 ORDER BY position, rowid", [id])?;
    let tasks = c::all(conn, "SELECT * FROM tasks WHERE project_id=?1 ORDER BY priority, rowid", [id])?;
    let mut items = Vec::new();
    let mut push = |code: &str, level: &str, reason: String, target: &str, row: &Value, at: &Value| {
        items.push(json!({"code":code,"level":level,"reason":reason,"target":target,"id":row["id"],"at":at}));
    };
    let active = project["status"] == "ACTIVE";
    if !project["current_phase_id"].is_null() && !phases.iter().any(|p| p["id"] == project["current_phase_id"]) {
        push("BROKEN_PHASE", "WARNING", "当前阶段关联失效".into(), "MAINLINE", project, &project["updated_at"]);
    }
    if !project["focus_task_id"].is_null() && !tasks.iter().any(|t| t["id"] == project["focus_task_id"] && t["phase_id"] == project["current_phase_id"]) {
        push("BROKEN_FOCUS", "WARNING", "关注任务关联失效或不属于当前阶段".into(), "MAINLINE", project, &project["updated_at"]);
    }
    if active && project["current_phase_id"].is_null() && (!phases.is_empty() || !tasks.is_empty()) {
        push("NO_MAINLINE", "INFO", "尚未设置当前阶段".into(), "MAINLINE", project, &project["updated_at"]);
    } else if active && project["focus_task_id"].is_null() && tasks.iter().any(|t| !t["phase_id"].is_null() && t["phase_id"] == project["current_phase_id"] && matches!(t["status"].as_str(), Some("PLANNED" | "IN_PROGRESS" | "BLOCKED" | "IMPLEMENTED" | "VERIFIED"))) {
        push("NO_FOCUS", "INFO", "当前阶段有待推进任务，但未设置关注任务".into(), "MAINLINE", project, &project["updated_at"]);
    }
    for phase in &phases {
        if phase["goal"].as_str().is_none_or(|g| g.trim().is_empty()) {
            push("NO_PHASE_GOAL", "INFO", format!("阶段「{}」缺少目标", phase["name"].as_str().unwrap_or_default()), "PHASE", phase, &phase["updated_at"]);
        }
    }
    let now = Utc::now();
    let overdue = |at: &Value, days| at.as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).is_some_and(|t| t <= now - Duration::days(days));
    let latest = c::all(conn, "SELECT e.* FROM executions e JOIN tasks t ON t.id=e.task_id AND t.project_id=e.project_id AND t.work_epoch=e.work_epoch WHERE e.project_id=?1 AND e.rowid=(SELECT n.rowid FROM executions n WHERE n.task_id=e.task_id AND n.work_epoch=e.work_epoch ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)", [id])?;
    for task in &tasks {
        let name = task["title"].as_str().unwrap_or_default();
        let status = task["status"].as_str().unwrap_or_default();
        let at = &task["updated_at"];
        if !task["phase_id"].is_null() && !phases.iter().any(|p| p["id"] == task["phase_id"]) {
            push("BROKEN_TASK_PHASE", "WARNING", format!("「{name}」的阶段关联失效"), "TASK", task, at);
        }
        if status == "BLOCKED" && task["block_reason"].as_str().is_none_or(|s| s.trim().is_empty()) {
            push("NO_BLOCK_REASON", "WARNING", format!("「{name}」缺少阻塞原因"), "TASK_STATUS", task, at);
        }
        if matches!(status, "ACCEPTED" | "CANCELLED" | "DEFERRED") { continue; }
        if active && overdue(at, 14) {
            push("TASK_STALE", "INFO", format!("「{name}」至少 14 天未更新"), "TASK", task, at);
        }
        if matches!(status, "IMPLEMENTED" | "VERIFIED") {
            let summary = lifecycle::coverage(conn, task)?;
            if summary["ready"] == true {
                push("PENDING_ACCEPTANCE", "INFO", format!("「{name}」已有有效验证，待人工验收"), "RESULTS", task, at);
            } else {
                push("NO_VALID_VERIFICATION", "WARNING", format!("「{name}」尚缺有效验证或有未解决失败"), "RESULTS", task, at);
            }
        }
        if let Some(e) = latest.iter().find(|e| e["task_id"] == task["id"]) {
            if matches!(e["outcome"].as_str(), Some("FAILED" | "INTERRUPTED")) {
                let outcome = if e["outcome"] == "FAILED" { "失败" } else { "中断" };
                push("EXECUTION_UNRESOLVED", "WARNING", format!("「{name}」当前轮次最新执行{outcome}"), "RESULTS", task, &e["created_at"]);
            }
        }
    }
    for req in c::all(conn,"SELECT * FROM requirements WHERE project_id=?1 AND status IN ('NEW','CONVERTED') ORDER BY priority,rowid",[id])? {
        let at = &req["updated_at"];
        let name = req["title"].as_str().unwrap_or_default();
        if req["status"] == "NEW" && active && overdue(at, 30) {
            push("REQUIREMENT_STALE", "INFO", format!("需求「{name}」至少 30 天未处理"), "REQUIREMENT", &req, at);
        }
        if req["status"] == "CONVERTED" {
            match tasks.iter().find(|t| t["id"] == req["converted_task_id"]) {
                None => push("BROKEN_CONVERSION", "WARNING", format!("需求「{name}」的转换关联失效"), "REQUIREMENT", &req, at),
                Some(t) if t["status"] == "PLANNED" && t["phase_id"].is_null() => push("UNSCHEDULED_CONVERSION", "INFO", format!("需求「{name}」已转任务，尚未排入阶段"), "TASK", t, &t["updated_at"]),
                _ => (),
            }
        }
    }
    // 同等级保持业务顺序，让可操作的警告先出现。
    items.sort_by_key(|item| item["level"] != "WARNING");
    Ok(items)
}

/// 验证登记的本地路径格式；拒绝 URL、设备路径及显式网络共享。
fn local_path(value: &str) -> Option<&Path> {
    let path = Path::new(value);
    if value.is_empty() || value.contains('\0') || value.starts_with(['/', '\\']) && value.as_bytes().get(1).is_some_and(|c| matches!(c, b'/' | b'\\')) { return None; }
    let drive = value.as_bytes().get(1) == Some(&b':') && value.as_bytes()[0].is_ascii_alphabetic();
    if value[(if drive { 2 } else { 0 })..].contains(':') { return None; }
    if drive && !path.is_absolute() { return None; }
    if !path.is_absolute() && path.components().any(|part| matches!(part, Component::RootDir | Component::Prefix(_) | Component::ParentDir)) { return None; }
    Some(path)
}

/// 原子保存一个入口引用，检查修订并保留原有引用记录。
fn save_path(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: PathInput = c::object(raw)?;
    c::id(&input.project_id)?;
    c::id(&input.request_id)?;
    c::text(&mut input.label, 1, 100)?;
    c::text(&mut input.path, 1, 1000)?;
    local_path(&input.path).ok_or_else(|| AppError::invalid("请输入本地绝对路径或不含上级跳转的相对路径，不支持 URL 和网络共享。"))?;
    if let Some(id) = &input.id { c::id(id)?; }
    if input.id.is_some() != input.expected_revision.is_some() { return Err(AppError::invalid("入口标识与修订必须同时提供。")); }
    c::command(conn, "key-path.save", &serde_json::to_value(&input)?, |tx| {
        c::project(tx, &input.project_id)?;
        let id = match &input.id {
            Some(id) => {
                let row = stored_path(tx, &input.project_id, id)?;
                c::revision(row["revision"].as_i64().unwrap_or_default(), input.expected_revision)?;
                tx.execute("UPDATE key_paths SET label=?1,path=?2,revision=revision+1,updated_at=?3 WHERE id=?4", params![input.label,input.path,c::now(),id])?;
                id.clone()
            }
            None => {
                let count: i64 = tx.query_row("SELECT count(*) FROM key_paths WHERE project_id=?1", [&input.project_id], |row| row.get(0))?;
                if count >= 20 { return Err(AppError::new("BUSINESS_RULE", "每个项目最多登记 20 个关键入口，可修改已有引用。")); }
                let id = c::new_id();
                tx.execute("INSERT INTO key_paths(id,project_id,label,path,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?5)", params![id,input.project_id,input.label,input.path,c::now()])?;
                id
            }
        };
        c::touch(tx, &input.project_id)?;
        Ok(json!({"id":id}))
    })
}

/// 只读取当前项目内指定入口，拒绝跨项目标识。
fn stored_path(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    c::owned_row(
        conn,
        "key_paths",
        project,
        id,
        "NOT_FOUND",
        "关键入口不存在或不属于当前项目。",
    )
}

/// 按当前项目根目录解析相对引用；不访问 URL，也不改写引用或保存检查结果。
fn check_path(conn: &Connection, key: PathKey) -> AppResult<Value> {
    c::id(&key.project_id)?;
    c::id(&key.id)?;
    let project = c::project(conn, &key.project_id)?;
    let row = stored_path(conn, &key.project_id, &key.id)?;
    let path = row["path"].as_str().and_then(local_path);
    let resolved = path.and_then(|path| {
        if path.is_absolute() { Some(PathBuf::from(path)) }
        else { project["directory"].as_str().and_then(local_path).filter(|p| p.is_absolute()).map(|root| root.join(path)) }
    });
    let status = match resolved.map(std::fs::metadata) {
        Some(Ok(_)) => "PRESENT",
        Some(Err(e)) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => "MISSING",
        Some(Err(e)) if e.kind() == ErrorKind::PermissionDenied => "INACCESSIBLE",
        _ => "UNKNOWN",
    };
    Ok(json!({"id":key.id,"revision":row["revision"],"status":status,"checked_at":c::now(),"absolute":path.is_some_and(Path::is_absolute)}))
}

/// 分派只读监督、按需路径检查和独立的路径登记命令。
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "supervision:detail" => {
            let key: ProjectKey = c::object(input)?;
            c::id(&key.project_id)?;
            let tx = conn.transaction()?;
            let project = c::project(&tx,&key.project_id)?;
            Ok(json!({"reminders":reminders(&tx,&project)?,"paths":c::all(&tx,"SELECT * FROM key_paths WHERE project_id=?1 ORDER BY rowid",[&key.project_id])?}))
        }
        "supervision:path-save" => save_path(conn,input),
        "supervision:path-check" => check_path(conn,c::object(input)?),
        _ => Err(AppError::invalid("不支持的监督命令")),
    }
}
