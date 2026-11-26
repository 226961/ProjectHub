//! Supplemental project memory and manually maintained session indexes.
use crate::{
    common as c,
    error::{AppError, AppResult},
    projects::parse,
};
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
struct SessionQuery {
    project_id: String,
    #[serde(default)]
    keyword: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionKey {
    project_id: String,
    session_id: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MemoryFields {
    #[serde(default)]
    constraints: String,
    #[serde(default)]
    key_directories: String,
    #[serde(default)]
    run_entry: String,
    #[serde(default)]
    data_location: String,
    #[serde(default)]
    next_step: String,
}
impl MemoryFields {
    fn validate(&mut self) -> AppResult<()> {
        for text in [
            &mut self.constraints,
            &mut self.key_directories,
            &mut self.run_entry,
            &mut self.data_location,
            &mut self.next_step,
        ] {
            c::text(text, 0, 10000)?;
        }
        Ok(())
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct IssueFields {
    title: String,
    #[serde(default)]
    details: String,
    #[serde(default)]
    resolved: bool,
}
impl IssueFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.title, 1, 150)?;
        c::text(&mut self.details, 0, 10000)
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SessionFields {
    title: String,
    #[serde(default)]
    agent: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    reference: String,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    snapshot_id: Option<String>,
}
impl SessionFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.title, 1, 150)?;
        c::text(&mut self.agent, 0, 200)?;
        c::text(&mut self.summary, 0, 10000)?;
        if self.reference.encode_utf16().count() > 10000 {
            return Err(AppError::invalid("会话引用不能超过10000个UTF-16单位"));
        }
        for id in [&self.task_id, &self.snapshot_id].into_iter().flatten() {
            c::id(id)?;
        }
        Ok(())
    }
    fn associations(&self, conn: &Connection, project: &str) -> AppResult<()> {
        if let Some(id) = &self.task_id {
            c::task(conn, project, id)?;
        }
        if let Some(id) = &self.snapshot_id {
            let snapshot = c::one(
                conn,
                "SELECT task_id FROM handoff_snapshots WHERE id=?1 AND project_id=?2",
                params![id, project],
            )?
            .ok_or_else(|| AppError::new("BUSINESS_RULE", "交接快照必须属于同一项目。"))?;
            if self
                .task_id
                .as_ref()
                .is_some_and(|task| snapshot["task_id"].as_str() != Some(task.as_str()))
            {
                return Err(AppError::new(
                    "BUSINESS_RULE",
                    "会话关联的任务与交接快照必须相符。",
                ));
            }
        }
        Ok(())
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveMemory {
    project_id: String,
    request_id: String,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    data: MemoryFields,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveRecord<T> {
    project_id: String,
    request_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    data: T,
}
impl<T> SaveRecord<T> {
    fn validate(&self) -> AppResult<()> {
        ids(&self.project_id, &self.request_id, self.expected_revision)?;
        if let Some(id) = &self.id {
            c::id(id)?;
        }
        if self.id.is_some() != self.expected_revision.is_some() {
            return Err(AppError::invalid(
                "新建无需版本；修改必须提供记录标识和当前修订号",
            ));
        }
        Ok(())
    }
}
fn ids(project: &str, request: &str, revision: Option<i64>) -> AppResult<()> {
    c::id(project)?;
    c::id(request)?;
    if let Some(revision) = revision {
        c::positive(revision)?;
    }
    Ok(())
}
fn memory(conn: &Connection, project: &str) -> AppResult<Option<Value>> {
    c::one(
        conn,
        "SELECT * FROM project_memories WHERE project_id=?1",
        [project],
    )
}
fn issue(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    c::owned_row(
        conn,
        "memory_issues",
        project,
        id,
        "NOT_FOUND",
        "问题不存在或不属于同一项目，请刷新。",
    )
}
fn session(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    c::owned_row(
        conn,
        "session_indexes",
        project,
        id,
        "NOT_FOUND",
        "会话不存在或不属于同一项目，请刷新。",
    )
}
fn save_memory(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveMemory = parse(raw)?;
    ids(
        &input.project_id,
        &input.request_id,
        input.expected_revision,
    )?;
    input.data.validate()?;
    c::command(conn, "memory.save", &serde_json::to_value(&input)?, |tx| {
        c::project(tx, &input.project_id)?;
        let before = memory(tx, &input.project_id)?;
        if let Some(row) = &before {
            c::revision(row["revision"].as_i64().unwrap(), input.expected_revision)?;
        } else if input.expected_revision.is_some() {
            return Err(AppError::new(
                "CONFLICT",
                "项目记忆尚未建立，请刷新后重新确认。",
            ));
        }
        let revision = before
            .as_ref()
            .map_or(1, |row| row["revision"].as_i64().unwrap() + 1);
        let now = c::now();
        let data = &input.data;
        if before.is_some() {
            tx.execute("UPDATE project_memories SET constraints=?1,key_directories=?2,run_entry=?3,data_location=?4,next_step=?5,revision=?6,updated_at=?7 WHERE project_id=?8",params![data.constraints,data.key_directories,data.run_entry,data.data_location,data.next_step,revision,now,input.project_id])?;
        } else {
            tx.execute(
                "INSERT INTO project_memories VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)",
                params![
                    input.project_id,
                    data.constraints,
                    data.key_directories,
                    data.run_entry,
                    data.data_location,
                    data.next_step,
                    revision,
                    now
                ],
            )?;
        }
        tx.execute("INSERT INTO project_memory_revisions SELECT * FROM project_memories WHERE project_id=?1",[&input.project_id])?;
        let after = memory(tx, &input.project_id)?.unwrap();
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "memory",
            &input.project_id,
            if before.is_some() {
                "memory.updated"
            } else {
                "memory.created"
            },
            before.as_ref().unwrap_or(&Value::Null),
            &after,
            "",
        )?;
        Ok(json!({"id":input.project_id}))
    })
}
fn save_issue(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveRecord<IssueFields> = parse(raw)?;
    input.validate()?;
    input.data.validate()?;
    c::command(
        conn,
        "memory.issue-save",
        &serde_json::to_value(&input)?,
        |tx| {
            c::project(tx, &input.project_id)?;
            let before = input
                .id
                .as_deref()
                .map(|id| issue(tx, &input.project_id, id))
                .transpose()?;
            if let Some(row) = &before {
                c::revision(row["revision"].as_i64().unwrap(), input.expected_revision)?;
            }
            let id = input.id.clone().unwrap_or_else(c::new_id);
            let now = c::now();
            let data = &input.data;
            if before.is_some() {
                tx.execute("UPDATE memory_issues SET title=?1,details=?2,resolved=?3,revision=revision+1,updated_at=?4 WHERE id=?5 AND project_id=?6",params![data.title,data.details,i64::from(data.resolved),now,id,input.project_id])?;
            } else {
                tx.execute(
                    "INSERT INTO memory_issues VALUES(?1,?2,?3,?4,?5,1,?6,?6)",
                    params![
                        id,
                        input.project_id,
                        data.title,
                        data.details,
                        i64::from(data.resolved),
                        now
                    ],
                )?;
            }
            let after = issue(tx, &input.project_id, &id)?;
            c::touch(tx, &input.project_id)?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "issue",
                &id,
                if before.is_some() {
                    "issue.updated"
                } else {
                    "issue.created"
                },
                before.as_ref().unwrap_or(&Value::Null),
                &after,
                "",
            )?;
            Ok(json!({"id":id}))
        },
    )
}
fn save_session(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveRecord<SessionFields> = parse(raw)?;
    input.validate()?;
    input.data.validate()?;
    c::command(
        conn,
        "memory.session-save",
        &serde_json::to_value(&input)?,
        |tx| {
            c::project(tx, &input.project_id)?;
            let before = input
                .id
                .as_deref()
                .map(|id| session(tx, &input.project_id, id))
                .transpose()?;
            if let Some(row) = &before {
                c::revision(row["revision"].as_i64().unwrap(), input.expected_revision)?;
            }
            input.data.associations(tx, &input.project_id)?;
            let id = input.id.clone().unwrap_or_else(c::new_id);
            let now = c::now();
            let data = &input.data;
            if before.is_some() {
                tx.execute("UPDATE session_indexes SET title=?1,agent=?2,summary=?3,reference=?4,task_id=?5,snapshot_id=?6,revision=revision+1,updated_at=?7 WHERE id=?8 AND project_id=?9",params![data.title,data.agent,data.summary,data.reference,data.task_id,data.snapshot_id,now,id,input.project_id])?;
            } else {
                tx.execute(
                    "INSERT INTO session_indexes VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?9)",
                    params![
                        id,
                        input.project_id,
                        data.title,
                        data.agent,
                        data.summary,
                        data.reference,
                        data.task_id,
                        data.snapshot_id,
                        now
                    ],
                )?;
            }
            let after = session(tx, &input.project_id, &id)?;
            c::touch(tx, &input.project_id)?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "session",
                &id,
                if before.is_some() {
                    "session.updated"
                } else {
                    "session.created"
                },
                before.as_ref().unwrap_or(&Value::Null),
                &after,
                "",
            )?;
            Ok(json!({"id":id}))
        },
    )
}
pub fn session_reference(conn: &Connection, input: Value) -> AppResult<String> {
    let key: SessionKey = parse(input)?;
    c::id(&key.project_id)?;
    c::id(&key.session_id)?;
    c::project(conn, &key.project_id)?;
    let saved = session(conn, &key.project_id, &key.session_id)?;
    let reference = saved["reference"]
        .as_str()
        .ok_or_else(|| AppError::storage("会话引用数据损坏"))?;
    if c::js_trim(reference).is_empty() {
        return Err(AppError::new("BUSINESS_RULE", "该会话尚未保存引用。"));
    }
    Ok(reference.to_owned())
}
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "memory:detail" => {
            let query: ProjectQuery = parse(input)?;
            c::id(&query.project_id)?;
            let tx = conn.transaction()?;
            c::project(&tx, &query.project_id)?;
            let result = json!({"memory":memory(&tx,&query.project_id)?,
                "issues":c::all(&tx,"SELECT * FROM memory_issues WHERE project_id=?1 ORDER BY resolved,updated_at DESC,rowid DESC",[&query.project_id])?,
                "revisions":c::all(&tx,"SELECT * FROM project_memory_revisions WHERE project_id=?1 ORDER BY revision DESC",[&query.project_id])?});
            tx.commit()?;
            Ok(result)
        }
        "memory:sessions" => {
            let mut query: SessionQuery = parse(input)?;
            c::id(&query.project_id)?;
            c::text(&mut query.keyword, 0, 1000)?;
            c::project(conn, &query.project_id)?;
            let literal = c::escape_like(&query.keyword);
            Ok(json!(c::all(conn,"SELECT * FROM session_indexes WHERE project_id=?1 AND (?2='' OR title LIKE ?3 ESCAPE '\\' OR agent LIKE ?3 ESCAPE '\\' OR summary LIKE ?3 ESCAPE '\\' OR reference LIKE ?3 ESCAPE '\\') ORDER BY updated_at DESC,rowid DESC",params![query.project_id,query.keyword,format!("%{literal}%")])?))
        }
        "memory:save" => save_memory(conn, input),
        "memory:issue-save" => save_issue(conn, input),
        "memory:session-save" => save_session(conn, input),
        _ => Err(AppError::invalid("不支持的项目记忆命令")),
    }
}
