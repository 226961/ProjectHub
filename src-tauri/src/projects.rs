//! Project, phase, task, requirement and directory commands on the existing v1-v5 schema.
use crate::{
    common as c,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

// Serde structs also accept positional arrays; Zod strict objects never do.
pub(crate) fn parse<T: serde::de::DeserializeOwned>(raw: Value) -> AppResult<T> {
    if !raw.is_object() || raw.get("data").is_some_and(|v| !v.is_object()) {
        return Err(AppError::invalid("输入及 data 必须为对象"));
    }
    Ok(serde_json::from_value(raw)?)
}
fn priority_default() -> i64 {
    1
}
fn required_nullable<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}
fn optional_id(value: &Option<String>) -> AppResult<()> {
    if let Some(v) = value {
        c::id(v)?;
    }
    Ok(())
}
fn edit(request: &str, id: &Option<String>, revision: Option<i64>) -> AppResult<()> {
    c::id(request)?;
    optional_id(id)?;
    if let Some(v) = revision {
        c::positive(v)?;
    }
    Ok(())
}
fn change(request: &str, project: &str, revision: i64) -> AppResult<()> {
    c::id(request)?;
    c::id(project)?;
    c::positive(revision)
}
fn range(value: i64, max: i64) -> AppResult<()> {
    if !(0..=max).contains(&value) {
        return Err(AppError::invalid("数值超出允许范围"));
    }
    Ok(())
}
fn business(message: &str) -> AppError {
    AppError::new("BUSINESS_RULE", message)
}
fn evidence(status: &str) -> bool {
    matches!(status, "IMPLEMENTED" | "VERIFIED" | "ACCEPTED")
}
fn unfocusable(status: &str) -> bool {
    matches!(status, "DEFERRED" | "CANCELLED" | "ACCEPTED")
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectFields {
    name: String,
    #[serde(default)]
    directory: Option<String>,
    #[serde(default)]
    goal: String,
    #[serde(default)]
    tech_stack: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default = "priority_default", deserialize_with = "crate::common::integer")]
    priority: i64,
}
impl ProjectFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.name, 1, 100)?;
        if let Some(v) = &mut self.directory {
            c::text(v, 1, 1000)?;
        }
        c::text(&mut self.goal, 0, 10000)?;
        c::text(&mut self.tech_stack, 0, 1000)?;
        c::text(&mut self.version, 0, 100)?;
        if self.tags.len() > 20 {
            return Err(AppError::invalid("标签最多 20 个"));
        }
        for tag in &mut self.tags {
            c::text(tag, 1, 30)?;
        }
        range(self.priority, 2)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PhaseFields {
    name: String,
    #[serde(default)]
    goal: String,
    #[serde(default, deserialize_with = "crate::common::integer")]
    position: i64,
}
impl PhaseFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.name, 1, 100)?;
        c::text(&mut self.goal, 0, 10000)?;
        range(self.position, 100000)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TaskFields {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    non_goals: String,
    #[serde(default)]
    acceptance: String,
    #[serde(default)]
    phase_id: Option<String>,
    #[serde(default = "priority_default", deserialize_with = "crate::common::integer")]
    priority: i64,
}
impl TaskFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.title, 1, 150)?;
        for text in [
            &mut self.description,
            &mut self.scope,
            &mut self.non_goals,
            &mut self.acceptance,
        ] {
            c::text(text, 0, 10000)?;
        }
        optional_id(&self.phase_id)?;
        range(self.priority, 2)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RequirementFields {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    category: String,
    #[serde(default = "priority_default", deserialize_with = "crate::common::integer")]
    priority: i64,
}
impl RequirementFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.title, 1, 150)?;
        c::text(&mut self.description, 0, 10000)?;
        c::text(&mut self.category, 0, 100)?;
        range(self.priority, 2)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectQuery {
    project_id: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveProject {
    request_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    data: ProjectFields,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveChild<T> {
    request_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    project_id: String,
    data: T,
    #[serde(default)]
    reason: String,
}
impl<T> SaveChild<T> {
    fn validate(&mut self) -> AppResult<()> {
        edit(&self.request_id, &self.id, self.expected_revision)?;
        c::id(&self.project_id)?;
        c::text(&mut self.reason, 0, 1000)
    }
}
/// 任务编辑输入；仅显式确认将写入请求回执，旧请求的规范化字段保持不变。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveTask {
    request_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    project_id: String,
    data: TaskFields,
    #[serde(default)]
    reason: String,
    #[serde(default, skip_serializing_if = "is_false")]
    impact_confirmed: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    reopen_confirmed: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    reopen_reason: String,
}
/// 供序列化省略未提供的确认；确保已保存的旧请求可按原内容重放。
fn is_false(value: &bool) -> bool {
    !value
}
impl SaveTask {
    /// 校验任务保存标识、修订及原因长度，原因按前端相同规则修剪空白。
    fn validate(&mut self) -> AppResult<()> {
        edit(&self.request_id, &self.id, self.expected_revision)?;
        c::id(&self.project_id)?;
        c::text(&mut self.reason, 0, 1000)?;
        c::text(&mut self.reopen_reason, 0, 1000)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectStatus {
    request_id: String,
    project_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    status: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Mainline {
    request_id: String,
    project_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    // Required nullable fields, not optional/default-null fields.
    #[serde(deserialize_with = "required_nullable")]
    phase_id: Option<String>,
    #[serde(deserialize_with = "required_nullable")]
    task_id: Option<String>,
    reason: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TaskTransition {
    request_id: String,
    project_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    task_id: String,
    status: String,
    #[serde(default)]
    reason: String,
    #[serde(default, skip_serializing_if = "is_false")]
    reopen_confirmed: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    reopen_reason: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveRequirement {
    request_id: String,
    project_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    data: RequirementFields,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RequirementTransition {
    request_id: String,
    project_id: String,
    requirement_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    status: String,
    #[serde(default)]
    reason: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ConvertRequirement {
    request_id: String,
    project_id: String,
    requirement_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    data: TaskFields,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Relink {
    request_id: String,
    project_id: String,
    #[serde(deserialize_with = "crate::common::integer")]
    expected_revision: i64,
    directory: String,
    confirmed_same_project: bool,
}

/// Lexical node:path.win32 absolute normalization. Never resolves a real directory.
fn directory(raw: &str) -> AppResult<String> {
    let path = raw.replace('/', "\\");
    let bytes = path.as_bytes();
    if path.contains('\0') {
        return Err(business("目录必须是 Windows 绝对路径。"));
    }
    let (root, tail) = if path.starts_with('\\') {
        let mut root = "\\".to_string();
        let mut start = 1;
        if path.starts_with("\\\\") && bytes.get(2).is_some_and(|b| *b != b'\\') {
            let server_start = 2;
            let server_end = path[server_start..].find('\\').map(|i| server_start + i);
            if let Some(end) = server_end {
                let share_start = end + path[end..].bytes().take_while(|b| *b == b'\\').count();
                if share_start < path.len() {
                    let share_end = path[share_start..]
                        .find('\\')
                        .map_or(path.len(), |i| share_start + i);
                    root = format!(
                        "\\\\{}\\{}\\",
                        &path[server_start..end],
                        &path[share_start..share_end]
                    );
                    start = share_end;
                }
            }
        }
        (root, &path[start..])
    } else if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'\\'
    {
        (path[..3].to_string(), &path[3..])
    } else {
        return Err(business("目录必须是 Windows 绝对路径。"));
    };
    let mut parts = Vec::new();
    for part in tail.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    Ok(format!("{root}{}", parts.join("\\")))
}
/// 为输入或历史目录生成词法键和可选真实路径键，不改写保存值；离线或无法解析时仍保留词法去重。
fn directory_identity(raw: &str) -> (String, Option<String>) {
    let normalized = directory(raw).unwrap_or_else(|_| raw.replace('/', "\\"));
    let resolved = crate::paths::resolve_ancestor(std::path::Path::new(&normalized))
        .ok()
        .map(|path| path.to_string_lossy().to_ascii_lowercase());
    (normalized.to_ascii_lowercase(), resolved)
}

/// 在当前事务内检查除 exclude 外的全部已绑定目录；命中词法或真实路径别名时返回业务冲突，读取失败则返回存储错误。
fn unique_directory(conn: &Connection, path: &str, exclude: &str) -> AppResult<()> {
    let candidate = directory_identity(path);
    let mut statement = conn.prepare(
        "SELECT directory FROM projects WHERE directory IS NOT NULL AND id!=?1",
    )?;
    let directories = statement.query_map([exclude], |row| row.get::<_, String>(0))?;
    for stored in directories {
        let existing = directory_identity(&stored?);
        if candidate.0 == existing.0
            || candidate.1.as_ref().is_some_and(|key| Some(key) == existing.1.as_ref())
        {
            return Err(business("该目录已关联其他项目，请打开原项目。"));
        }
    }
    Ok(())
}
fn requirement(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    c::owned_row(
        conn,
        "requirements",
        project,
        id,
        "BUSINESS_RULE",
        "需求必须属于同一项目。",
    )
}
fn clear_focus(conn: &Connection, project: &Value, request: &str, reason: &str) -> AppResult<()> {
    if project["focus_task_id"].is_null() {
        return Ok(());
    }
    let id = project["id"].as_str().unwrap();
    c::update(conn, "projects", id, &json!({"focus_task_id":null}))?;
    c::history(
        conn,
        request,
        id,
        "project",
        id,
        "mainline.cleared",
        &json!({"phase_id":project["current_phase_id"],"task_id":project["focus_task_id"]}),
        &json!({"phase_id":project["current_phase_id"],"task_id":null}),
        reason,
    )
}
fn new_row(mut data: Value, id: &str, project: Option<&str>) -> Value {
    data["id"] = json!(id);
    data["created_at"] = json!(c::now());
    data["updated_at"] = data["created_at"].clone();
    if let Some(p) = project {
        data["project_id"] = json!(p);
    }
    data
}
fn create_task(
    conn: &Connection,
    project: &str,
    data: &TaskFields,
    request: &str,
    reason: &str,
) -> AppResult<String> {
    let id = c::new_id();
    c::insert(
        conn,
        "tasks",
        &new_row(serde_json::to_value(data)?, &id, Some(project)),
    )?;
    c::touch(conn, project)?;
    c::history(
        conn,
        request,
        project,
        "task",
        &id,
        "task.created",
        &Value::Null,
        &c::task(conn, project, &id)?,
        reason,
    )?;
    Ok(id)
}
/// 在调用者的导入事务内复用阶段字段校验并创建阶段，返回新标识；失败由外层整体回滚。
pub(crate) fn create_plan_phase(conn: &Connection, project: &str, data: Value, request: &str) -> AppResult<String> {
    let mut fields: PhaseFields = c::object(data)?;
    fields.validate()?;
    let id = c::new_id();
    c::insert(conn,"project_phases",&new_row(serde_json::to_value(fields)?,&id,Some(project)))?;
    c::history(conn,request,project,"phase",&id,"phase.created",&Value::Null,&c::phase(conn,project,&id)?,"固定模板导入")?;
    Ok(id)
}

/// 在调用者事务内复用任务字段及关联校验，只创建计划中任务，不登记执行或验收。
pub(crate) fn create_plan_task(conn: &Connection, project: &str, data: Value, request: &str) -> AppResult<String> {
    let mut fields: TaskFields = c::object(data)?;
    fields.validate()?;
    if let Some(phase) = &fields.phase_id { c::phase(conn,project,phase)?; }
    create_task(conn,project,&fields,request,"固定模板导入")
}

/// 首页与项目详情共用的当前状态统计，空范围也返回完整的八种状态。
#[derive(Serialize)]
struct TaskProgress {
    task_count: i64,
    regular_task_count: i64,
    status_counts: BTreeMap<&'static str, i64>,
}
impl Default for TaskProgress {
    /// 初始化零任务统计，供空项目和空阶段共用。
    fn default() -> Self {
        Self {
            task_count: 0,
            regular_task_count: 0,
            status_counts: [
                "PLANNED", "IN_PROGRESS", "BLOCKED", "IMPLEMENTED", "VERIFIED", "ACCEPTED",
                "DEFERRED", "CANCELLED",
            ]
            .into_iter()
            .map(|status| (status, 0))
            .collect(),
        }
    }
}
impl TaskProgress {
    /// 将同一当前状态的任务计入唯一桶，延期和取消不计入常规推进。非法状态返回读取错误。
    fn add(&mut self, status: &str, count: i64) -> AppResult<()> {
        let bucket = self.status_counts.get_mut(status)
            .ok_or_else(|| AppError::storage("任务状态数据损坏"))?;
        *bucket += count;
        self.task_count += count;
        if !matches!(status, "DEFERRED" | "CANCELLED") {
            self.regular_task_count += count;
        }
        Ok(())
    }
}

/// 从原始记忆、阻塞任务和未解决问题批量生成只读摘要；项目参数为空时查询全局，否则仅查指定项目。
/// 摘要最多列出三条依据，截取正文前 240 字并返回是否截断；任何读取失败均返回错误而非空摘要。
fn action_summaries(conn: &Connection, project: Option<&str>) -> AppResult<HashMap<String, Value>> {
    let mut summaries = HashMap::new();
    for row in c::all(conn, "SELECT project_id,next_step,updated_at FROM project_memories WHERE (?1 IS NULL OR project_id=?1)", [project])? {
        let id = row["project_id"].as_str().unwrap().to_owned();
        let summary = summaries.entry(id).or_insert_with(empty_action_summary);
        summary["memory"] = json!({"next_step":row["next_step"],"updated_at":row["updated_at"]});
    }
    for row in c::all(conn, "SELECT project_id,id,title,substr(block_reason,1,240) AS reason,length(block_reason)>240 AS truncated FROM (
        SELECT project_id,id,title,block_reason,row_number() OVER (PARTITION BY project_id ORDER BY priority,created_at,id) AS position
        FROM tasks WHERE status='BLOCKED' AND (?1 IS NULL OR project_id=?1)) WHERE position<=3 ORDER BY project_id,position", [project])? {
        let summary = summaries.entry(row["project_id"].as_str().unwrap().to_owned()).or_insert_with(empty_action_summary);
        summary["blocked_tasks"].as_array_mut().unwrap().push(json!({"id":row["id"],"title":row["title"],"reason":row["reason"],"truncated":row["truncated"]==1}));
    }
    for row in c::all(conn, "SELECT project_id,id,title,substr(details,1,240) AS details,length(details)>240 AS truncated,total FROM (
        SELECT project_id,id,title,details,count(*) OVER (PARTITION BY project_id) AS total,
        row_number() OVER (PARTITION BY project_id ORDER BY updated_at DESC,rowid DESC) AS position
        FROM memory_issues WHERE resolved=0 AND (?1 IS NULL OR project_id=?1)) WHERE position<=3 ORDER BY project_id,position", [project])? {
        let summary = summaries.entry(row["project_id"].as_str().unwrap().to_owned()).or_insert_with(empty_action_summary);
        summary["open_issue_count"] = row["total"].clone();
        summary["open_issues"].as_array_mut().unwrap().push(json!({"id":row["id"],"title":row["title"],"details":row["details"],"truncated":row["truncated"]==1}));
    }
    Ok(summaries)
}

/// 未创建记忆或依据记录时使用明确空值，区别于查询错误。
fn empty_action_summary() -> Value {
    json!({"memory":null,"blocked_tasks":[],"open_issue_count":0,"open_issues":[]})
}

/// 在同一只读快照内批量读取项目及其当前任务统计和行动摘要，返回首页列表。
fn list(conn: &mut Connection) -> AppResult<Value> {
    let read = conn.transaction()?;
    let mut progress_by_project: HashMap<String, TaskProgress> = HashMap::new();
    {
        let mut grouped = read.prepare("SELECT project_id,status,count(*) FROM tasks GROUP BY project_id,status")?;
        let mut groups = grouped.query([])?;
        while let Some(row) = groups.next()? {
            let status: String = row.get(1)?;
            progress_by_project.entry(row.get(0)?).or_default().add(&status, row.get(2)?)?;
        }
    }
    let mut rows = c::all(&read, &format!("SELECT p.*, ph.name AS current_phase_name, t.title AS focus_task_title,
        (SELECT count(*) FROM project_phases x WHERE x.project_id=p.id) AS phase_count,
        (SELECT count(*) FROM requirements r WHERE r.project_id=p.id AND r.status='NEW') AS new_requirement_count,
        (SELECT count(*) FROM tasks t WHERE t.project_id=p.id AND {}) AS pending_acceptance_count
        FROM projects p LEFT JOIN project_phases ph ON ph.id=p.current_phase_id LEFT JOIN tasks t ON t.id=p.focus_task_id
        ORDER BY p.updated_at DESC,p.id", crate::history::PENDING_TASK), [])?;
    let mut action_by_project = action_summaries(&read, None)?;
    for row in &mut rows {
        row["action_summary"] = action_by_project.remove(row["id"].as_str().unwrap_or_default()).unwrap_or_else(empty_action_summary);
        row["tags"] = serde_json::from_str(row["tags"].as_str().unwrap_or("[]"))
            .map_err(|_| AppError::storage("项目标签数据损坏"))?;
        let progress = progress_by_project.remove(row["id"].as_str().unwrap_or_default()).unwrap_or_default();
        row["task_count"] = json!(progress.task_count);
        row["regular_task_count"] = json!(progress.regular_task_count);
        row["blocked_count"] = json!(progress.status_counts["BLOCKED"]);
        row["in_progress_count"] = json!(progress.status_counts["IN_PROGRESS"]);
        row["status_counts"] = json!(progress.status_counts);
    }
    read.commit()?;
    Ok(json!(rows))
}

/// 按项目 ID 读取同一工作区快照，返回全项目、各阶段与未分配任务统计及可人工验收的任务 ID。
fn detail(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let input: ProjectQuery = parse(raw)?;
    c::id(&input.project_id)?;
    let id = &input.project_id;
    let read = conn.transaction()?;
    let project = c::project(&read, id)?;
    let phases = c::all(&read, "SELECT * FROM project_phases WHERE project_id=?1 ORDER BY position,created_at,id", [id])?;
    let tasks = c::all(&read, "SELECT * FROM tasks WHERE project_id=?1 ORDER BY priority,created_at,id", [id])?;
    let mut progress = TaskProgress::default();
    let mut unassigned_progress = TaskProgress::default();
    let mut phase_progress: HashMap<_, TaskProgress> = phases.iter().filter_map(|phase| phase["id"].as_str())
        .map(|id| (id, TaskProgress::default())).collect();
    for task in &tasks {
        let status = task["status"].as_str().unwrap_or_default();
        progress.add(status, 1)?;
        if let Some(phase) = task["phase_id"].as_str().and_then(|id| phase_progress.get_mut(id)) {
            phase.add(status, 1)?;
        } else {
            // 旧数据的阶段关联失效时也保留任务，归入未分配组展示，但不修改关联。
            unassigned_progress.add(status, 1)?;
        }
    }
    let pending_acceptance_task_ids: Vec<String> = {
        let mut pending = read.prepare(&format!("SELECT t.id FROM tasks t WHERE t.project_id=?1 AND {} ORDER BY t.id", crate::history::PENDING_TASK))?;
        let rows = pending.query_map([id], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    let action_summary = action_summaries(&read, Some(id))?.remove(id).unwrap_or_else(empty_action_summary);
    let result = json!({"project":project,"phases":phases,"tasks":tasks,"action_summary":action_summary,
        "progress":progress,"phase_progress":phase_progress,"unassigned_progress":unassigned_progress,
        "pending_acceptance_task_ids":pending_acceptance_task_ids,
        "requirements":c::all(&read,"SELECT * FROM requirements WHERE project_id=?1 ORDER BY created_at DESC,rowid DESC",[id])?,
        "history":c::all(&read,"SELECT * FROM activity_logs WHERE project_id=?1 ORDER BY created_at DESC,rowid DESC LIMIT 100",[id])?});
    read.commit()?;
    Ok(result)
}
fn save_project(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveProject = parse(raw)?;
    edit(&input.request_id, &input.id, input.expected_revision)?;
    input.data.validate()?;
    c::command(conn, "project.save", &serde_json::to_value(&input)?, |tx| {
        let before = input
            .id
            .as_deref()
            .map(|id| c::project(tx, id))
            .transpose()?;
        if let Some(b) = &before {
            c::revision(b["revision"].as_i64().unwrap(), input.expected_revision)?;
        }
        let dir = input.data.directory.as_deref().map(directory).transpose()?;
        if let Some(b) = &before {
            if b["directory"]
                .as_str()
                .is_some_and(|old| Some(old) != dir.as_deref())
            {
                return Err(business("已关联目录不能更换或移除，请使用重关联操作。"));
            }
        }
        if let Some(d) = &dir {
            unique_directory(tx, d, input.id.as_deref().unwrap_or(""))?;
        }
        let id = input.id.clone().unwrap_or_else(c::new_id);
        let mut fields = serde_json::to_value(&input.data)?;
        fields["directory"] = json!(dir);
        let mut tags = Vec::new();
        for tag in &input.data.tags {
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
        fields["tags"] = json!(serde_json::to_string(&tags)?);
        if before.is_some() {
            c::update(tx, "projects", &id, &fields)?;
        } else {
            c::insert(tx, "projects", &new_row(fields, &id, None))?;
        }
        c::history(
            tx,
            &input.request_id,
            &id,
            "project",
            &id,
            if before.is_some() {
                "project.updated"
            } else {
                "project.created"
            },
            before.as_ref().unwrap_or(&Value::Null),
            &c::project(tx, &id)?,
            "",
        )?;
        Ok(json!({"id":id}))
    })
}
fn project_status(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let input: ProjectStatus = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    if !matches!(input.status.as_str(), "ACTIVE" | "PAUSED" | "ARCHIVED") {
        return Err(AppError::invalid("项目状态不正确"));
    }
    c::command(
        conn,
        "project.status",
        &serde_json::to_value(&input)?,
        |tx| {
            let before = c::project(tx, &input.project_id)?;
            c::revision(
                before["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            if before["status"] != input.status {
                c::update(
                    tx,
                    "projects",
                    &input.project_id,
                    &json!({"status":input.status}),
                )?;
                c::history(
                    tx,
                    &input.request_id,
                    &input.project_id,
                    "project",
                    &input.project_id,
                    "project.status",
                    &json!({"status":before["status"]}),
                    &json!({"status":input.status}),
                    "",
                )?;
            }
            Ok(json!({"id":input.project_id}))
        },
    )
}
fn save_phase(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveChild<PhaseFields> = parse(raw)?;
    input.validate()?;
    input.data.validate()?;
    c::command(conn, "phase.save", &serde_json::to_value(&input)?, |tx| {
        let project = c::project(tx, &input.project_id)?;
        let before = input
            .id
            .as_deref()
            .map(|id| c::phase(tx, &input.project_id, id))
            .transpose()?;
        if let Some(b) = &before {
            c::revision(b["revision"].as_i64().unwrap(), input.expected_revision)?;
            if project["current_phase_id"] == b["id"]
                && b["goal"] != input.data.goal
                && input.reason.is_empty()
            {
                return Err(business("修改当前阶段目标需要说明原因并确认。"));
            }
        }
        let id = input.id.clone().unwrap_or_else(c::new_id);
        let fields = serde_json::to_value(&input.data)?;
        if before.is_some() {
            c::update(tx, "project_phases", &id, &fields)?;
        } else {
            c::insert(
                tx,
                "project_phases",
                &new_row(fields, &id, Some(&input.project_id)),
            )?;
        }
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "phase",
            &id,
            if before.is_some() {
                "phase.updated"
            } else {
                "phase.created"
            },
            before.as_ref().unwrap_or(&Value::Null),
            &c::phase(tx, &input.project_id, &id)?,
            &input.reason,
        )?;
        Ok(json!({"id":id}))
    })
}
/// 判断任务当前已验收，或暂时阻塞但仍持有可恢复的已验收状态。
fn accepted_lineage(task: &Value) -> bool {
    task["status"] == "ACCEPTED"
        || (task["status"] == "BLOCKED" && task["resume_status"] == "ACCEPTED")
}

/// 在同一事务内校验任务修订与影响确认并保存字段；涉及已验收记录时另需重开意图及原因，拒绝不写入。
fn save_task(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveTask = parse(raw)?;
    input.validate()?;
    input.data.validate()?;
    c::command(conn, "task.save", &serde_json::to_value(&input)?, |tx| {
        let project = c::project(tx, &input.project_id)?;
        let before = input
            .id
            .as_deref()
            .map(|id| c::task(tx, &input.project_id, id))
            .transpose()?;
        if let Some(b) = &before {
            c::revision(b["revision"].as_i64().unwrap(), input.expected_revision)?;
        }
        if let Some(ph) = &input.data.phase_id {
            c::phase(tx, &input.project_id, ph)?;
        }
        if let Some(b) = &before {
            if project["focus_task_id"] == b["id"]
                && json!(input.data.phase_id) != project["current_phase_id"]
            {
                if input.reason.is_empty() {
                    return Err(business(
                        "移动当前关注任务需要说明原因，确认后会清除关注关系。",
                    ));
                }
                clear_focus(tx, &project, &input.request_id, &input.reason)?;
            }
        }
        let Some(before) = before else {
            return Ok(
                json!({"id":create_task(tx,&input.project_id,&input.data,&input.request_id,&input.reason)?}),
            );
        };
        let id = before["id"].as_str().unwrap();
        let mut fields = serde_json::to_value(&input.data)?;
        // 元数据变化不影响证据；五项任务正文变化会开启新轮次并解除当前执行关联。
        let content_changed = ["title", "description", "scope", "non_goals", "acceptance"]
            .into_iter()
            .any(|key| before[key] != fields[key]);
        if content_changed && !input.impact_confirmed {
            return Err(business("任务正文变化会影响当前工作轮次与执行关联，请先确认影响。"));
        }
        let reopening = content_changed && accepted_lineage(&before);
        if reopening && (!input.reopen_confirmed || input.reopen_reason.is_empty()) {
            return Err(business("修改已验收任务正文需要明确确认重开并填写原因。"));
        }
        if content_changed {
            fields["work_epoch"] = json!(before["work_epoch"].as_i64().unwrap() + 1);
            fields["current_execution_id"] = Value::Null;
            if before["status"] == "BLOCKED"
                && evidence(before["resume_status"].as_str().unwrap_or(""))
            {
                fields["resume_status"] = json!("IN_PROGRESS");
            }
            if evidence(before["status"].as_str().unwrap_or("")) {
                fields["status"] = json!("IN_PROGRESS");
            }
        }
        c::update(tx, "tasks", id, &fields)?;
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "task",
            id,
            "task.updated",
            &before,
            &c::task(tx, &input.project_id, id)?,
            if reopening { &input.reopen_reason } else { &input.reason },
        )?;
        Ok(json!({"id":id}))
    })
}
fn mainline(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: Mainline = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    optional_id(&input.phase_id)?;
    optional_id(&input.task_id)?;
    c::text(&mut input.reason, 1, 1000)?;
    c::command(
        conn,
        "project.mainline",
        &serde_json::to_value(&input)?,
        |tx| {
            let project = c::project(tx, &input.project_id)?;
            c::revision(
                project["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            if let Some(ph) = &input.phase_id {
                c::phase(tx, &input.project_id, ph)?;
            }
            if let Some(t) = &input.task_id {
                let task = c::task(tx, &input.project_id, t)?;
                if input.phase_id.is_none()
                    || task["phase_id"] != json!(input.phase_id)
                    || unfocusable(task["status"].as_str().unwrap_or(""))
                {
                    return Err(business("关注任务必须属于当前阶段，且未延期、取消或验收。"));
                }
            }
            if project["current_phase_id"] != json!(input.phase_id)
                || project["focus_task_id"] != json!(input.task_id)
            {
                c::update(
                    tx,
                    "projects",
                    &input.project_id,
                    &json!({"current_phase_id":input.phase_id,"focus_task_id":input.task_id}),
                )?;
                c::history(
                    tx,
                    &input.request_id,
                    &input.project_id,
                    "project",
                    &input.project_id,
                    "mainline.changed",
                    &json!({"phase_id":project["current_phase_id"],"task_id":project["focus_task_id"]}),
                    &json!({"phase_id":input.phase_id,"task_id":input.task_id}),
                    &input.reason,
                )?;
            }
            Ok(json!({"id":input.project_id}))
        },
    )
}
/// 在事务内迁移任务状态；可逆阻塞不重开，丢弃已验收恢复链时须显式确认并开启新轮次。
fn transition_task(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: TaskTransition = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    c::id(&input.task_id)?;
    c::text(&mut input.reason, 0, 1000)?;
    c::text(&mut input.reopen_reason, 0, 1000)?;
    if !matches!(
        input.status.as_str(),
        "PLANNED"
            | "IN_PROGRESS"
            | "BLOCKED"
            | "DEFERRED"
            | "CANCELLED"
            | "IMPLEMENTED"
            | "VERIFIED"
            | "ACCEPTED"
            | "RESUME"
    ) {
        return Err(AppError::invalid("任务状态不正确"));
    }
    c::command(
        conn,
        "task.transition",
        &serde_json::to_value(&input)?,
        |tx| {
            let project = c::project(tx, &input.project_id)?;
            let before = c::task(tx, &input.project_id, &input.task_id)?;
            c::revision(
                before["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            let resume = input.status == "RESUME";
            let status = if resume {
                before["resume_status"].as_str()
            } else {
                Some(input.status.as_str())
            };
            let status = status
                .filter(|_| !resume || before["status"] == "BLOCKED")
                .ok_or_else(|| business("只有阻塞任务可以恢复阻塞前状态。"))?;
            if evidence(status)
                && !(resume
                    && before["current_execution_id"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty()))
            {
                return Err(business(
                    "完成态需通过 A4 执行/验证/验收记录推进，不能直接切换。",
                ));
            }
            if status == "BLOCKED" && input.reason.is_empty() {
                return Err(business("阻塞必须填写原因。"));
            }
            if before["status"] == status
                && (status != "BLOCKED" || before["block_reason"] == input.reason)
            {
                return Ok(json!({"id":input.task_id}));
            }
            // 暂时阻塞与恢复阻塞前的已验收状态均保留执行及轮次；永久离开才重开。
            let reopening = accepted_lineage(&before) && !matches!(status, "ACCEPTED" | "BLOCKED");
            if reopening && (!input.reopen_confirmed || input.reopen_reason.is_empty()) {
                return Err(business("离开已验收状态需要明确确认重开并填写原因。"));
            }
            if project["focus_task_id"] == before["id"] && unfocusable(status) {
                if input.reason.is_empty() {
                    return Err(business("此操作将清除当前关注任务，请填写调整原因。"));
                }
                clear_focus(tx, &project, &input.request_id, &input.reason)?;
            }
            let block_reason = if status == "BLOCKED" {
                input.reason.as_str()
            } else {
                ""
            };
            let resume_status = if status == "BLOCKED" {
                if before["status"] == "BLOCKED" {
                    before["resume_status"].clone()
                } else {
                    before["status"].clone()
                }
            } else {
                Value::Null
            };
            let mut fields =
                json!({"status":status,"block_reason":block_reason,"resume_status":resume_status});
            if reopening || (status == "IN_PROGRESS" && before["status"] != "IN_PROGRESS" && !resume) {
                fields["work_epoch"] = json!(before["work_epoch"].as_i64().unwrap() + 1);
                fields["current_execution_id"] = Value::Null;
            }
            c::update(tx, "tasks", &input.task_id, &fields)?;
            c::touch(tx, &input.project_id)?;
            let mut before_history = json!({"status":before["status"],"block_reason":before["block_reason"]});
            let mut after_history = json!({"status":status,"block_reason":block_reason});
            if reopening {
                for field in ["resume_status", "work_epoch", "current_execution_id"] {
                    before_history[field] = before[field].clone();
                    after_history[field] = fields[field].clone();
                }
            }
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "task",
                &input.task_id,
                "task.status",
                &before_history,
                &after_history,
                if reopening { &input.reopen_reason } else { &input.reason },
            )?;
            Ok(json!({"id":input.task_id}))
        },
    )
}
fn save_requirement(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveRequirement = parse(raw)?;
    edit(&input.request_id, &input.id, input.expected_revision)?;
    c::id(&input.project_id)?;
    input.data.validate()?;
    c::command(
        conn,
        "requirement.save",
        &serde_json::to_value(&input)?,
        |tx| {
            c::project(tx, &input.project_id)?;
            let before = input
                .id
                .as_deref()
                .map(|id| requirement(tx, &input.project_id, id))
                .transpose()?;
            if let Some(b) = &before {
                c::revision(b["revision"].as_i64().unwrap(), input.expected_revision)?;
                if b["status"] == "CONVERTED" {
                    return Err(business("已转任务的需求保留原始内容，请编辑关联任务。"));
                }
            }
            let id = input.id.clone().unwrap_or_else(c::new_id);
            let fields = serde_json::to_value(&input.data)?;
            if before.is_some() {
                c::update(tx, "requirements", &id, &fields)?;
            } else {
                c::insert(
                    tx,
                    "requirements",
                    &new_row(fields, &id, Some(&input.project_id)),
                )?;
            }
            c::touch(tx, &input.project_id)?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "requirement",
                &id,
                if before.is_some() {
                    "requirement.updated"
                } else {
                    "requirement.created"
                },
                before.as_ref().unwrap_or(&Value::Null),
                &requirement(tx, &input.project_id, &id)?,
                "",
            )?;
            Ok(json!({"id":id}))
        },
    )
}
/// 按修订号调整需求状态；已处理必须说明原因，转换历史不允许改写。
fn transition_requirement(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: RequirementTransition = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    c::id(&input.requirement_id)?;
    c::text(&mut input.reason, 0, 1000)?;
    if input.status == "HANDLED" && input.reason.is_empty() {
        return Err(AppError::invalid("已处理需求必须填写处理说明。"));
    }
    if !matches!(input.status.as_str(), "NEW" | "DEFERRED" | "REJECTED" | "HANDLED") {
        return Err(AppError::invalid("需求状态不正确"));
    }
    c::command(
        conn,
        "requirement.transition",
        &serde_json::to_value(&input)?,
        |tx| {
            let before = requirement(tx, &input.project_id, &input.requirement_id)?;
            c::revision(
                before["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            if before["status"] == "CONVERTED" {
                return Err(business("已转任务的需求不能恢复或改变状态；转换历史保留。"));
            }
            if before["status"] == input.status {
                return Ok(json!({"id":input.requirement_id}));
            }
            if before["status"] != "NEW" && input.status != "NEW" {
                return Err(business("请先恢复为待处理，再决定下一步。"));
            }
            c::update(
                tx,
                "requirements",
                &input.requirement_id,
                &json!({"status":input.status}),
            )?;
            c::touch(tx, &input.project_id)?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "requirement",
                &input.requirement_id,
                "requirement.status",
                &json!({"status":before["status"]}),
                &json!({"status":input.status}),
                &input.reason,
            )?;
            Ok(json!({"id":input.requirement_id}))
        },
    )
}
fn convert_requirement(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: ConvertRequirement = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    c::id(&input.requirement_id)?;
    input.data.validate()?;
    c::command(
        conn,
        "requirement.convert",
        &serde_json::to_value(&input)?,
        |tx| {
            let before = requirement(tx, &input.project_id, &input.requirement_id)?;
            // Return the original task even for a NEW request ID carrying the old revision.
            if before["status"] == "CONVERTED"
                && before["converted_task_id"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty())
            {
                return Ok(json!({"id":before["converted_task_id"]}));
            }
            c::revision(
                before["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            if before["status"] != "NEW" {
                return Err(business("请先将需求恢复为待处理，再确认转任务。"));
            }
            if let Some(ph) = &input.data.phase_id {
                c::phase(tx, &input.project_id, ph)?;
            }
            let id = create_task(tx, &input.project_id, &input.data, &input.request_id, "")?;
            c::update(
                tx,
                "requirements",
                &input.requirement_id,
                &json!({"status":"CONVERTED","converted_task_id":id}),
            )?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "requirement",
                &input.requirement_id,
                "requirement.converted",
                &before,
                &requirement(tx, &input.project_id, &input.requirement_id)?,
                "",
            )?;
            Ok(json!({"id":id}))
        },
    )
}
fn relink(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let input: Relink = parse(raw)?;
    change(
        &input.request_id,
        &input.project_id,
        input.expected_revision,
    )?;
    // Unlike projectFields.directory, relinkInput.directory does NOT trim.
    if !input.confirmed_same_project
        || !(1..=1000).contains(&input.directory.encode_utf16().count())
    {
        return Err(AppError::invalid("请确认重关联同一项目并填写目录"));
    }
    c::command(
        conn,
        "project.relink",
        &serde_json::to_value(&input)?,
        |tx| {
            let before = c::project(tx, &input.project_id)?;
            c::revision(
                before["revision"].as_i64().unwrap(),
                Some(input.expected_revision),
            )?;
            let dir = directory(&input.directory)?;
            unique_directory(tx, &dir, &input.project_id)?;
            c::update(tx, "projects", &input.project_id, &json!({"directory":dir}))?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "project",
                &input.project_id,
                "project.relinked",
                &json!({"directory":before["directory"]}),
                &json!({"directory":dir}),
                "用户确认同一项目；仅更新目录关联",
            )?;
            Ok(json!({"id":input.project_id}))
        },
    )
}

pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "projects:list" | "data:recent" => {
            // The bridge represents legacy no-argument (undefined) input as null.
            if !input.is_null() {
                return Err(AppError::invalid("此查询不接受参数"));
            }
            if channel == "projects:list" {
                list(conn)
            } else {
                Ok(json!(c::all(conn,"SELECT a.id,a.project_id,p.name AS project_name,a.action,a.created_at,a.reason FROM activity_logs a JOIN projects p ON p.id=a.project_id ORDER BY a.created_at DESC,a.rowid DESC LIMIT 12",[])?))
            }
        }
        "projects:detail" => detail(conn, input),
        "projects:save" => save_project(conn, input),
        "projects:save-phase" => save_phase(conn, input),
        "projects:save-task" => save_task(conn, input),
        "projects:status" => project_status(conn, input),
        "projects:mainline" => mainline(conn, input),
        "projects:task-transition" => transition_task(conn, input),
        "requirements:save" => save_requirement(conn, input),
        "requirements:transition" => transition_requirement(conn, input),
        "requirements:convert" => convert_requirement(conn, input),
        "data:relink" => relink(conn, input),
        _ => Err(AppError::invalid("不支持的项目命令")),
    }
}
