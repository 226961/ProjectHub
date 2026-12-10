//! Read-only recovery drafts and immutable, user-confirmed context snapshots.
use crate::{
    common as c,
    error::{AppError, AppResult},
    projects::parse,
};
use chrono::DateTime;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectQuery {
    project_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotKey {
    project_id: String,
    snapshot_id: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    body: String,
    generated_at: String,
    source_refs: Vec<String>,
    #[serde(deserialize_with = "c::integer")]
    source_revision: i64,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveContext {
    project_id: String,
    request_id: String,
    #[serde(deserialize_with = "c::integer")]
    expected_revision: i64,
    draft: Draft,
}
impl Draft {
    fn validate(&self) -> AppResult<()> {
        if self.body.is_empty() || self.body.encode_utf16().count() > 150000 {
            return Err(AppError::invalid(
                "上下文正文不能为空或超过150000个UTF-16单位",
            ));
        }
        c::positive(self.source_revision)?;
        if self.source_refs.len() > 1000
            || self
                .source_refs
                .iter()
                .any(|s| s.encode_utf16().count() > 1000)
        {
            return Err(AppError::invalid(
                "上下文来源最多1000项，每项最多1000个UTF-16单位",
            ));
        }
        iso_time(&self.generated_at)
    }
}
// Match the strict ISO shape used by contextDraft, preserving the original timezone/text.
fn iso_time(value: &str) -> AppResult<()> {
    let bytes = value.as_bytes();
    let invalid = || AppError::invalid("生成时间必须为带时区的 ISO 日期时间");
    if !value.is_ascii()
        || bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return Err(invalid());
    }
    for i in [0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18] {
        if !bytes[i].is_ascii_digit() {
            return Err(invalid());
        }
    }
    if &value[17..19] > "59" {
        return Err(invalid());
    }
    let zone = if value.ends_with('Z') {
        bytes.len() - 1
    } else {
        let start = bytes.len() - 6;
        if !matches!(bytes[start], b'+' | b'-')
            || bytes[start + 3] != b':'
            || ![start + 1, start + 2, start + 4, start + 5]
                .iter()
                .all(|&i| bytes[i].is_ascii_digit())
            || &value[start + 1..start + 3] > "23"
            || &value[start + 4..] > "59"
        {
            return Err(invalid());
        }
        start
    };
    if zone < 19 {
        return Err(invalid());
    }
    let fractional = &value[19..zone];
    if !fractional.is_empty()
        && (!fractional.starts_with('.')
            || fractional.len() == 1
            || !fractional[1..].bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(invalid());
    }
    DateTime::parse_from_rfc3339(value).map_err(|_| invalid())?;
    Ok(())
}
fn string<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or("")
}
fn text<'a>(row: &'a Value, key: &str, missing: &'a str) -> &'a str {
    let value = string(row, key);
    if c::js_trim(value).is_empty() {
        missing
    } else {
        value
    }
}
fn status(value: &str) -> &str {
    match value {
        "PLANNED" => "计划中",
        "IN_PROGRESS" => "进行中",
        "BLOCKED" => "已阻塞",
        "DEFERRED" => "已延期",
        "CANCELLED" => "已取消",
        "IMPLEMENTED" => "已实现",
        "VERIFIED" => "已验证",
        "ACCEPTED" => "已验收",
        _ => "未知状态",
    }
}
#[derive(Default)]
struct Sources {
    values: Vec<String>,
    omitted: bool,
}
fn source(refs: &mut Sources, kind: &str, id: &str) {
    let reference = format!("{kind}:{id}");
    if !refs.values.contains(&reference) {
        if refs.values.len() < 1000 {
            refs.values.push(reference);
        } else {
            refs.omitted = true;
        }
    }
}
fn audit_source(
    conn: &Connection,
    project: &str,
    kind: &str,
    id: &str,
    refs: &mut Sources,
) -> AppResult<()> {
    if let Some(log)=c::one(conn,"SELECT id FROM activity_logs WHERE project_id=?1 AND entity_type=?2 AND entity_id=?3 ORDER BY rowid DESC LIMIT 1",params![project,kind,id])? {
        source(refs,"activity",string(&log,"id"));
    }
    Ok(())
}
fn section(body: &mut String, title: &str, content: &str) {
    // Reserve space for the user's next step, unknown information and omission notices.
    let limit: usize = match title {
        "下一步" => 143000,
        "未确认信息" => 148000,
        "汇总省略说明" => 150000,
        _ => 131000,
    };
    let maximum = match title {
        "项目目标" => 12000,
        "当前主线和任务状态" => 35000,
        "项目记忆" => 18000,
        "最近执行记录" => 10000,
        "本轮有效依据" => 15000,
        "技术决策" => 15000,
        "未解决问题" => 10000,
        "手动会话索引和引用" => 20000,
        "下一步" => 12000,
        "未确认信息" => 5000,
        _ => 1000,
    };
    let header = format!("\n## {title}\n");
    let available = limit
        .saturating_sub(body.encode_utf16().count() + header.encode_utf16().count() + 1)
        .min(maximum);
    body.push_str(&header);
    if content.encode_utf16().count() <= available {
        body.push_str(content);
    } else {
        let notice = "\n[本节内容已按汇总预算省略；完整记录请按本节来源或项目详情查看。]";
        let prefix = available.saturating_sub(notice.encode_utf16().count());
        body.push_str(utf16_prefix(content, prefix));
        body.push_str(utf16_prefix(notice, available - prefix));
    }
    body.push('\n');
}
fn utf16_prefix(value: &str, maximum: usize) -> &str {
    let mut units = 0;
    for (index, ch) in value.char_indices() {
        units += ch.len_utf16();
        if units > maximum {
            return &value[..index];
        }
    }
    value
}
fn omitted_items(
    conn: &Connection,
    project: &str,
    table: &str,
    label: &str,
    shown: usize,
    content: &mut String,
) -> AppResult<()> {
    let condition = if table == "memory_issues" {
        " AND resolved=0"
    } else {
        ""
    };
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) FROM {table} WHERE project_id=?1{condition}"),
        [project],
        |r| r.get(0),
    )?;
    if total > shown as i64 {
        content.push_str(&format!(
            "\n[已省略 {} 条{label}；完整{label}列表来源：project:{project}。]\n",
            total - shown as i64
        ));
    }
    Ok(())
}
fn decode_sources(mut row: Value) -> AppResult<Value> {
    let sources: Vec<String> = serde_json::from_str(
        row["source_refs"]
            .as_str()
            .ok_or_else(|| AppError::storage("上下文来源数据损坏"))?,
    )
    .map_err(|_| AppError::storage("上下文来源必须为字符串数组"))?;
    if sources.len() > 1000 || sources.iter().any(|s| s.encode_utf16().count() > 1000) {
        return Err(AppError::storage("上下文来源数据超出长度限制"));
    }
    row["source_refs"] = json!(sources);
    Ok(row)
}

fn validate_sources(conn: &Connection, project: &str, sources: &[String]) -> AppResult<()> {
    let error = || {
        AppError::new(
            "BUSINESS_RULE",
            "草稿内部来源不存在或不属于当前项目，请重新生成并核对。",
        )
    };
    if !sources
        .iter()
        .any(|source| source == &format!("project:{project}"))
    {
        return Err(AppError::new(
            "BUSINESS_RULE",
            "草稿必须包含当前项目来源，请重新生成并核对。",
        ));
    }
    for source in sources {
        let Some((kind, key)) = source.split_once(':') else {
            continue;
        };
        let exists = match kind {
            "memory-revision" | "decision-revision" => {
                let (id, revision) = key.split_once(':').ok_or_else(error)?;
                c::id(id).map_err(|_| error())?;
                let revision = revision.parse::<i64>().map_err(|_| error())?;
                c::positive(revision).map_err(|_| error())?;
                let (table, column) = if kind == "memory-revision" {
                    ("project_memory_revisions", "project_id")
                } else {
                    ("decision_revisions", "decision_id")
                };
                conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE {column}=?1 AND revision=?2 AND project_id=?3)"),params![id,revision,project],|r|r.get::<_,bool>(0))?
            }
            "verification" | "acceptance" => {
                c::id(key).map_err(|_| error())?;
                let table = if kind == "verification" {
                    "verifications"
                } else {
                    "acceptances"
                };
                conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table} v JOIN executions e ON e.id=v.execution_id WHERE v.id=?1 AND e.project_id=?2)"),params![key,project],|r|r.get::<_,bool>(0))?
            }
            _ => {
                let (table, column, project_column) = match kind {
                    "project" => ("projects", "id", "id"),
                    "task" => ("tasks", "id", "project_id"),
                    "phase" => ("project_phases", "id", "project_id"),
                    "memory" => ("project_memories", "project_id", "project_id"),
                    "activity" => ("activity_logs", "id", "project_id"),
                    "execution" => ("executions", "id", "project_id"),
                    "decision" => ("decisions", "id", "project_id"),
                    "session" => ("session_indexes", "id", "project_id"),
                    "issue" => ("memory_issues", "id", "project_id"),
                    "snapshot" => ("handoff_snapshots", "id", "project_id"),
                    _ => continue, // Free text and external references are preserved as supplied.
                };
                c::id(key).map_err(|_| error())?;
                conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE {column}=?1 AND {project_column}=?2)"),params![key,project],|r|r.get::<_,bool>(0))?
            }
        };
        if !exists {
            return Err(error());
        }
    }
    Ok(())
}
pub fn snapshot(conn: &Connection, input: Value) -> AppResult<Value> {
    let key: SnapshotKey = parse(input)?;
    c::id(&key.project_id)?;
    c::id(&key.snapshot_id)?;
    c::project(conn, &key.project_id)?;
    let row = c::one(
        conn,
        "SELECT * FROM context_snapshots WHERE id=?1 AND project_id=?2",
        params![key.snapshot_id, key.project_id],
    )?
    .ok_or_else(|| AppError::new("NOT_FOUND", "上下文快照不存在或不属于同一项目，请刷新。"))?;
    decode_sources(row)
}

// Evidence is effective only for the current execution and work epoch, with matching state.
fn evidence(
    conn: &Connection,
    project: &str,
    task: &Value,
    refs: &mut Sources,
) -> AppResult<(String, bool)> {
    let missing = || {
        format!(
            "- {}：本轮尚无有效通过记录；实现、验证与人工验收分别核对。",
            string(task, "title")
        )
    };
    let Some(id) = task["current_execution_id"].as_str() else {
        return Ok((missing(), false));
    };
    let Some(execution) = c::one(
        conn,
        "SELECT * FROM executions WHERE id=?1 AND project_id=?2 AND task_id=?3",
        params![id, project, string(task, "id")],
    )?
    else {
        return Ok((missing(), false));
    };
    source(refs, "execution", id);
    if execution["work_epoch"] != task["work_epoch"]
        || execution["outcome"] != "SUCCESS"
        || !["IMPLEMENTED", "VERIFIED", "ACCEPTED"].contains(&string(task, "status"))
    {
        return Ok((missing(), false));
    }
    let proofs=c::all(conn,"SELECT v.*,r.passed_id AS resolved_by,p.execution_id AS resolver_execution_id,p.passed AS resolver_passed,p.state AS resolver_state,p.scope AS resolver_scope,p.covers_scope AS resolver_covers FROM verifications v LEFT JOIN verification_resolutions r ON r.failed_id=v.id LEFT JOIN verifications p ON p.id=r.passed_id WHERE v.execution_id=?1 ORDER BY v.created_at DESC,v.rowid DESC",[id])?;
    let mut unresolved = false;
    for proof in &proofs {
        source(refs, "verification", string(proof, "id"));
        if proof["passed"] == 0 {
            let resolved = proof["resolver_execution_id"] == execution["id"]
                && proof["resolver_passed"] == 1
                && proof["resolver_state"] == execution["state"]
                && (proof["resolver_covers"] == 1 || proof["resolver_scope"] == proof["scope"]);
            if resolved {
                source(refs, "verification", string(proof, "resolved_by"));
            } else {
                unresolved = true;
            }
        }
    }
    let valid: Vec<_> = proofs
        .iter()
        .filter(|v| v["passed"] == 1 && v["covers_scope"] == 1 && v["state"] == execution["state"])
        .collect();
    if unresolved {
        return Ok((
            format!(
                "{}\n  未解决验证失败；通过记录不能替代失败解决登记。",
                missing()
            ),
            false,
        ));
    }
    if valid.is_empty() {
        return Ok((missing(), false));
    }
    let mut content=format!("- {}：本轮有效通过记录（任务登记状态：{}）。\n  当前执行：{}；状态：{}；来源：execution:{}",string(task,"title"),status(string(task,"status")),string(&execution,"summary"),string(&execution,"state"),id);
    for proof in &valid {
        content.push_str(&format!(
            "\n  - {}；范围：{}；命令：{}；结果：{}；引用：{}；来源：verification:{}",
            string(proof, "method"),
            string(proof, "scope"),
            string(proof, "command"),
            string(proof, "notes"),
            text(proof, "references", "未记录外部引用"),
            string(proof, "id")
        ));
    }
    let acceptances = c::all(
        conn,
        "SELECT * FROM acceptances WHERE execution_id=?1 ORDER BY created_at DESC,rowid DESC",
        [id],
    )?;
    let mut accepted = false;
    for acceptance in acceptances {
        source(refs, "acceptance", string(&acceptance, "id"));
        let ids: Vec<String> = serde_json::from_str(string(&acceptance, "verification_ids"))
            .map_err(|_| AppError::storage("验收来源数据损坏"))?;
        let supported = !ids.is_empty()
            && ids
                .iter()
                .all(|id| valid.iter().any(|v| string(v, "id") == id));
        if acceptance["passed"] == 1 && supported && task["status"] == "ACCEPTED" {
            accepted = true;
            content.push_str(&format!(
                "\n  人工验收通过记录：{}；来源：acceptance:{}",
                string(&acceptance, "notes"),
                string(&acceptance, "id")
            ));
        } else if acceptance["passed"] == 0 {
            content.push_str(&format!(
                "\n  人工验收未通过：{}；来源：acceptance:{}",
                string(&acceptance, "notes"),
                string(&acceptance, "id")
            ));
        }
    }
    if !accepted {
        content.push_str("\n  尚未确认本轮人工验收通过，不推定任务完成。");
    }
    Ok((content, true))
}

pub(crate) fn draft(conn: &Connection, project_id: &str) -> AppResult<Value> {
    let project = c::project(conn, project_id)?;
    let generated_at = c::now();
    let mut refs = Sources::default();
    let mut unknown = Vec::new();
    source(&mut refs, "project", project_id);
    let phase = project["current_phase_id"]
        .as_str()
        .map(|id| c::phase(conn, project_id, id))
        .transpose()?;
    let focus = project["focus_task_id"]
        .as_str()
        .map(|id| c::task(conn, project_id, id))
        .transpose()?;
    // Cite saved content revisions. A restore can advance the write token alone.
    let memory = c::one(
        conn,
        "SELECT m.*, (SELECT max(revision) FROM project_memory_revisions r WHERE r.project_id=m.project_id) AS content_revision
         FROM project_memories m WHERE m.project_id=?1",
        [project_id],
    )?
    .unwrap_or(Value::Null);
    let tasks=c::all(conn,"SELECT * FROM tasks WHERE project_id=?1 AND (phase_id=?2 OR id=?3) ORDER BY (id=?3) DESC,priority ASC,created_at,rowid LIMIT 80",params![project_id,project["current_phase_id"].as_str(),project["focus_task_id"].as_str()])?;
    let mut body=format!("# 项目上下文：{}\n\n- 生成时间：{}\n- 来源项目修订号：{}\n- 项目登记状态：{}\n- 项目目录：{}\n- 技术栈：{}\n\n事实来自已保存记录；规则建议与未确认信息单独列出。",string(&project,"name"),generated_at,project["revision"],string(&project,"status"),text(&project,"directory","未关联项目目录"),text(&project,"tech_stack","未记录技术栈"));
    section(
        &mut body,
        "项目目标",
        text(&project, "goal", "未记录项目目标"),
    );
    for (key, label) in [
        ("goal", "未记录项目目标"),
        ("tech_stack", "未记录技术栈"),
        ("directory", "未关联项目目录"),
    ] {
        if c::js_trim(string(&project, key)).is_empty() {
            unknown.push(label.to_owned());
        }
    }
    let mut mainline = String::new();
    if let Some(phase) = &phase {
        source(&mut refs, "phase", string(phase, "id"));
        mainline.push_str(&format!(
            "- 当前阶段：{}；目标：{}；来源：phase:{}\n",
            string(phase, "name"),
            text(phase, "goal", "未记录阶段目标"),
            string(phase, "id")
        ));
        if c::js_trim(string(phase, "goal")).is_empty() {
            unknown.push("未记录阶段目标".into());
        }
    } else {
        mainline.push_str("- 未设置当前阶段\n");
        unknown.push("未设置当前阶段".into());
    }
    if let Some(focus) = &focus {
        mainline.push_str(&format!(
            "- 关注任务：{}；登记状态：{}\n",
            string(focus, "title"),
            status(string(focus, "status"))
        ));
    } else {
        mainline.push_str("- 未设置关注任务\n");
        unknown.push("未设置关注任务".into());
    }
    for task in &tasks {
        source(&mut refs, "task", string(task, "id"));
        mainline.push_str(&format!("- {}：{}；工作轮次：{}；来源：task:{}\n  目标：{}\n  允许范围：{}\n  不做范围：{}\n  验收条件：{}\n",string(task,"title"),status(string(task,"status")),task["work_epoch"],string(task,"id"),text(task,"description","未补充任务说明"),text(task,"scope","未记录任务范围"),text(task,"non_goals","未记录不做范围"),text(task,"acceptance","未记录验收条件")));
        if task["status"] == "BLOCKED" {
            mainline.push_str(&format!("  阻塞原因：{}\n", string(task, "block_reason")));
        }
    }
    let task_total: i64 = conn.query_row(
        "SELECT count(*) FROM tasks WHERE project_id=?1 AND (phase_id=?2 OR id=?3)",
        params![
            project_id,
            project["current_phase_id"].as_str(),
            project["focus_task_id"].as_str()
        ],
        |r| r.get(0),
    )?;
    if task_total > tasks.len() as i64 {
        mainline.push_str(&format!(
            "\n[已省略 {} 条同阶段任务；完整任务列表来源：project:{project_id}。]\n",
            task_total - tasks.len() as i64
        ));
    }
    section(&mut body, "当前主线和任务状态", &mainline);
    let mut memory_text = String::new();
    if !memory.is_null() {
        source(&mut refs, "memory", project_id);
        source(
            &mut refs,
            "memory-revision",
            &format!("{}:{}", project_id, memory["content_revision"]),
        );
    }
    for (field, label, missing) in [
        ("constraints", "约束", "未记录约束"),
        ("key_directories", "关键目录", "未记录关键目录"),
        ("run_entry", "运行入口", "未记录运行入口"),
        ("data_location", "数据位置", "未记录数据位置"),
    ] {
        memory_text.push_str(&format!("- {label}：{}\n", text(&memory, field, missing)));
        if c::js_trim(string(&memory, field)).is_empty() {
            unknown.push(missing.to_owned());
        }
    }
    section(&mut body, "项目记忆", &memory_text);

    let executions=c::all(conn,"SELECT e.*,t.title AS task_title,t.work_epoch AS current_work_epoch,t.current_execution_id FROM executions e JOIN tasks t ON t.id=e.task_id AND t.project_id=e.project_id WHERE e.project_id=?1 ORDER BY e.created_at DESC,e.rowid DESC LIMIT 12",[project_id])?;
    let mut recent = String::from("最近最多12条执行；成功登记本身不代表当前任务已验证或已验收。\n");
    if executions.is_empty() {
        recent.push_str("暂无执行记录。");
    }
    for execution in executions {
        let id = string(&execution, "id");
        source(&mut refs, "execution", id);
        source(&mut refs, "task", string(&execution, "task_id"));
        if let Some(snapshot) = execution["snapshot_id"].as_str() {
            source(&mut refs, "snapshot", snapshot);
        }
        let current = execution["id"] == execution["current_execution_id"]
            && execution["work_epoch"] == execution["current_work_epoch"];
        let outcome = match string(&execution, "outcome") {
            "SUCCESS" => "成功",
            "FAILED" => "失败",
            "INTERRUPTED" => "中断",
            _ => "未知",
        };
        recent.push_str(&format!(
            "- {}｜{}｜{}｜{}\n  摘要：{}；状态：{}；工作轮次：{}；来源：execution:{}\n",
            string(&execution, "created_at"),
            string(&execution, "task_title"),
            if current {
                "本轮当前执行"
            } else {
                "历史执行"
            },
            outcome,
            string(&execution, "summary"),
            string(&execution, "state"),
            execution["work_epoch"],
            id
        ));
    }
    section(&mut body, "最近执行记录", &recent);
    let mut effective = Vec::new();
    let mut focus_valid = false;
    for task in &tasks {
        let (content, valid) = evidence(conn, project_id, task, &mut refs)?;
        if focus.as_ref().is_some_and(|f| f["id"] == task["id"]) {
            focus_valid = valid;
        }
        if !valid && !["CANCELLED", "DEFERRED"].contains(&string(task, "status")) {
            unknown.push(format!(
                "{}：本轮有效验证和人工验收仍需核对",
                string(task, "title")
            ));
        }
        effective.push(content);
    }
    let effective_text = effective.join("\n");
    section(
        &mut body,
        "本轮有效依据",
        if effective_text.is_empty() {
            "未设置主线任务，本轮尚无有效通过记录。"
        } else {
            &effective_text
        },
    );
    let decisions = c::all(
        conn,
        "SELECT d.*, (SELECT max(revision) FROM decision_revisions r WHERE r.decision_id=d.id) AS content_revision
         FROM decisions d WHERE d.project_id=?1 ORDER BY d.updated_at DESC,d.rowid DESC LIMIT 80",
        [project_id],
    )?;
    let decision_count = decisions.len();
    let mut decision_text = String::new();
    for decision in decisions {
        let id = string(&decision, "id");
        source(&mut refs, "decision", id);
        source(
            &mut refs,
            "decision-revision",
            &format!("{}:{}", id, decision["content_revision"]),
        );
        if let Some(task) = decision["task_id"].as_str() {
            source(&mut refs, "task", task);
        }
        decision_text.push_str(&format!(
            "- {}；来源：decision:{}；修订号：{}\n  结论：{}\n  理由：{}\n  备选：{}\n  影响：{}\n",
            string(&decision, "title"),
            id,
            decision["content_revision"],
            string(&decision, "conclusion"),
            string(&decision, "rationale"),
            text(&decision, "alternatives", "未记录"),
            text(&decision, "impact", "未记录"),
        ));
    }
    omitted_items(
        conn,
        project_id,
        "decisions",
        "决策",
        decision_count,
        &mut decision_text,
    )?;
    section(
        &mut body,
        "技术决策",
        if decision_text.is_empty() {
            "暂无已登记决策。"
        } else {
            &decision_text
        },
    );
    let issues=c::all(conn,"SELECT * FROM memory_issues WHERE project_id=?1 AND resolved=0 ORDER BY updated_at DESC,rowid DESC LIMIT 80",[project_id])?;
    let issue_count = issues.len();
    let mut issue_text = String::new();
    for issue in issues {
        let id = string(&issue, "id");
        source(&mut refs, "issue", id);
        audit_source(conn, project_id, "issue", id, &mut refs)?;
        issue_text.push_str(&format!(
            "- {}；来源：issue:{}\n  详情：{}\n",
            string(&issue, "title"),
            id,
            text(&issue, "details", "未补充详情")
        ));
    }
    omitted_items(
        conn,
        project_id,
        "memory_issues",
        "未解决问题",
        issue_count,
        &mut issue_text,
    )?;
    section(
        &mut body,
        "未解决问题",
        if issue_text.is_empty() {
            "暂无已登记的未解决问题；未登记不代表没有问题。"
        } else {
            &issue_text
        },
    );
    // 仅待处理需求属于续接遗留；历史中的已处理记录不转成待办。
    let pending = c::all(conn, "SELECT id,title FROM requirements WHERE project_id=?1 AND status='NEW' ORDER BY priority,rowid LIMIT 11", [project_id])?;
    if !pending.is_empty() {
        let mut available = String::new();
        for req in pending.iter().take(10) {
            let id = string(req,"id");
            source(&mut refs,"requirement",id);
            available.push_str(&format!("- {}；来源：requirement:{id}\n",string(req,"title")));
        }
        if pending.len() > 10 { available.push_str("[其余待处理需求见需求池]\n"); }
        section(&mut body,"待处理需求",&available);
    }
    let sessions = c::all(
        conn,
        "SELECT * FROM session_indexes WHERE project_id=?1 ORDER BY updated_at DESC,rowid DESC LIMIT 80",
        [project_id],
    )?;
    let session_count = sessions.len();
    let mut session_text = String::new();
    for session in sessions {
        let id = string(&session, "id");
        source(&mut refs, "session", id);
        audit_source(conn, project_id, "session", id, &mut refs)?;
        session_text.push_str(&format!(
            "- {}｜Agent：{}；来源：session:{}\n  摘要：{}\n  原始引用：{}\n",
            string(&session, "title"),
            text(&session, "agent", "未记录"),
            id,
            text(&session, "summary", "未记录"),
            text(&session, "reference", "未保存引用")
        ));
        if let Some(task) = session["task_id"].as_str() {
            source(&mut refs, "task", task);
            session_text.push_str(&format!("  关联任务：task:{task}\n"));
        }
        if let Some(snapshot) = session["snapshot_id"].as_str() {
            source(&mut refs, "snapshot", snapshot);
            session_text.push_str(&format!("  关联交接快照：snapshot:{snapshot}\n"));
        }
    }
    omitted_items(
        conn,
        project_id,
        "session_indexes",
        "会话",
        session_count,
        &mut session_text,
    )?;
    section(
        &mut body,
        "手动会话索引和引用",
        if session_text.is_empty() {
            "暂无手工登记会话。"
        } else {
            &session_text
        },
    );
    let next = if !c::js_trim(string(&memory, "next_step")).is_empty() {
        format!("用户记录：{}", string(&memory, "next_step"))
    } else if let Some(focus) = &focus {
        let action = match string(focus, "status") {
            "BLOCKED" => format!("先核对并处理阻塞：{}", string(focus, "block_reason")),
            "IMPLEMENTED" => "核对当前执行，补充覆盖任务范围的验证并登记结果".into(),
            "VERIFIED" if focus_valid => "核对本轮有效依据，完成用户人工验收".into(),
            "VERIFIED" => "先核对当前执行的工作轮次、验证范围及未解决失败".into(),
            "ACCEPTED" | "CANCELLED" => "由用户选定后续关注任务".into(),
            "DEFERRED" => "由用户确认恢复时机后继续".into(),
            "IN_PROGRESS" => "围绕已登记范围继续执行，完成后分别登记实现和验证".into(),
            _ => "确认任务范围和验收条件后启动任务".into(),
        };
        format!(
            "规则建议（根据关注任务登记状态生成，需用户确认）：{}；任务：{}。",
            action,
            string(focus, "title")
        )
    } else {
        "规则建议（需用户确认）：核对项目目标与当前阶段，选择并设置关注任务。".into()
    };
    section(&mut body, "下一步", &next);
    if let Some(focus) = &focus {
        for (field, label) in [
            ("scope", "关注任务未记录允许范围"),
            ("acceptance", "关注任务未记录验收条件"),
        ] {
            if c::js_trim(string(focus, field)).is_empty() {
                unknown.push(label.into());
            }
        }
    }
    unknown.push("原始会话与项目运行环境未自动读取；实际代码和数据状态需要用户核对。".into());
    section(
        &mut body,
        "未确认信息",
        &unknown
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n"),
    );
    if refs.omitted {
        section(&mut body,"汇总省略说明",&format!("部分来源已省略（来源数组上限1000项）；完整记录按项目来源 project:{project_id} 查看。"));
    }
    let draft = Draft {
        body,
        generated_at,
        source_refs: refs.values,
        source_revision: project["revision"].as_i64().unwrap(),
    };
    draft.validate()?;
    Ok(serde_json::to_value(draft)?)
}
fn save(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    if raw.get("draft").is_some_and(|v| !v.is_object()) {
        return Err(AppError::invalid("上下文草稿必须为对象"));
    }
    let input: SaveContext = parse(raw)?;
    c::id(&input.project_id)?;
    c::id(&input.request_id)?;
    c::positive(input.expected_revision)?;
    input.draft.validate()?;
    c::command(conn, "context.save", &serde_json::to_value(&input)?, |tx| {
        let project = c::project(tx, &input.project_id)?;
        c::revision(
            project["revision"].as_i64().unwrap(),
            Some(input.expected_revision),
        )?;
        c::revision(input.draft.source_revision, Some(input.expected_revision))?;
        validate_sources(tx, &input.project_id, &input.draft.source_refs)?;
        let id = c::new_id();
        let draft = &input.draft;
        tx.execute(
            "INSERT INTO context_snapshots VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![
                id,
                input.project_id,
                draft.body,
                draft.generated_at,
                serde_json::to_string(&draft.source_refs)?,
                draft.source_revision,
                c::now()
            ],
        )?;
        let after = snapshot(tx, json!({"project_id":input.project_id,"snapshot_id":id}))?;
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "context",
            &id,
            "context.saved",
            &Value::Null,
            &after,
            "用户确认保存上下文草稿",
        )?;
        Ok(json!({"id":id}))
    })
}
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "context:draft" => {
            let query: ProjectQuery = parse(input)?;
            c::id(&query.project_id)?;
            let tx = conn.transaction()?;
            let result = draft(&tx, &query.project_id)?;
            tx.commit()?;
            Ok(result)
        }
        "context:save" => save(conn, input),
        "context:list" => {
            let query: ProjectQuery = parse(input)?;
            c::id(&query.project_id)?;
            c::project(conn, &query.project_id)?;
            let rows=c::all(conn,"SELECT * FROM context_snapshots WHERE project_id=?1 ORDER BY created_at DESC,rowid DESC",[&query.project_id])?;
            Ok(json!(rows
                .into_iter()
                .map(decode_sources)
                .collect::<AppResult<Vec<_>>>()?))
        }
        "context:detail" => snapshot(conn, input),
        _ => Err(AppError::invalid("不支持的上下文命令")),
    }
}
