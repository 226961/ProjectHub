//! B1 decisions: latest row plus an immutable snapshot for every revision.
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
struct DecisionQuery {
    project_id: String,
    decision_id: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DecisionFields {
    title: String,
    conclusion: String,
    rationale: String,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    alternatives: String,
    #[serde(default)]
    impact: String,
}
impl DecisionFields {
    fn validate(&mut self) -> AppResult<()> {
        c::text(&mut self.title, 1, 150)?;
        c::text(&mut self.conclusion, 1, 10000)?;
        c::text(&mut self.rationale, 1, 10000)?;
        c::text(&mut self.alternatives, 0, 10000)?;
        c::text(&mut self.impact, 0, 10000)?;
        if let Some(id) = &self.task_id {
            c::id(id)?;
        }
        Ok(())
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SaveDecision {
    project_id: String,
    request_id: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default, deserialize_with = "crate::common::optional_integer")]
    expected_revision: Option<i64>,
    data: DecisionFields,
}
fn decision(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    c::owned_row(
        conn,
        "decisions",
        project,
        id,
        "NOT_FOUND",
        "决策不存在或不属于同一项目，请刷新。",
    )
}
fn save(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: SaveDecision = parse(raw)?;
    c::id(&input.project_id)?;
    c::id(&input.request_id)?;
    if let Some(id) = &input.id {
        c::id(id)?;
    }
    if let Some(revision) = input.expected_revision {
        c::positive(revision)?;
    }
    if input.id.is_some() != input.expected_revision.is_some() {
        return Err(AppError::invalid("新建无需版本；修订必须提供当前版本"));
    }
    input.data.validate()?;
    c::command(
        conn,
        "decision.save",
        &serde_json::to_value(&input)?,
        |tx| {
            c::project(tx, &input.project_id)?;
            let before = input
                .id
                .as_deref()
                .map(|id| decision(tx, &input.project_id, id))
                .transpose()?;
            if let Some(b) = &before {
                c::revision(b["revision"].as_i64().unwrap(), input.expected_revision)?;
            }
            if let Some(t) = &input.data.task_id {
                c::task(tx, &input.project_id, t)?;
            }
            let id = input.id.clone().unwrap_or_else(c::new_id);
            let now = c::now();
            let revision = before
                .as_ref()
                .map_or(1, |b| b["revision"].as_i64().unwrap() + 1);
            let created = before
                .as_ref()
                .and_then(|b| b["created_at"].as_str())
                .unwrap_or(&now);
            let data = &input.data;
            // One timestamp for the current row and immutable snapshot, as in B1.
            if before.is_some() {
                tx.execute("UPDATE decisions SET title=?1,conclusion=?2,rationale=?3,task_id=?4,alternatives=?5,impact=?6,revision=?7,updated_at=?8 WHERE id=?9 AND project_id=?10", params![data.title,data.conclusion,data.rationale,data.task_id,data.alternatives,data.impact,revision,now,id,input.project_id])?;
            } else {
                tx.execute("INSERT INTO decisions(id,project_id,task_id,title,conclusion,rationale,alternatives,impact,revision,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)", params![id,input.project_id,data.task_id,data.title,data.conclusion,data.rationale,data.alternatives,data.impact,revision,created,now])?;
            }
            tx.execute("INSERT INTO decision_revisions(decision_id,project_id,task_id,title,conclusion,rationale,alternatives,impact,revision,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", params![id,input.project_id,data.task_id,data.title,data.conclusion,data.rationale,data.alternatives,data.impact,revision,now])?;
            c::touch(tx, &input.project_id)?;
            c::history(
                tx,
                &input.request_id,
                &input.project_id,
                "decision",
                &id,
                if before.is_some() {
                    "decision.updated"
                } else {
                    "decision.created"
                },
                before.as_ref().unwrap_or(&Value::Null),
                &decision(tx, &input.project_id, &id)?,
                "",
            )?;
            Ok(json!({"id":id}))
        },
    )
}
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "decisions:list" => {
            let input: ProjectQuery = parse(input)?;
            c::id(&input.project_id)?;
            c::project(conn, &input.project_id)?;
            Ok(json!(c::all(
                conn,
                "SELECT * FROM decisions WHERE project_id=?1 ORDER BY updated_at DESC,id",
                [&input.project_id]
            )?))
        }
        "decisions:detail" => {
            let input: DecisionQuery = parse(input)?;
            c::id(&input.project_id)?;
            c::id(&input.decision_id)?;
            c::project(conn, &input.project_id)?;
            Ok(
                json!({"decision":decision(conn,&input.project_id,&input.decision_id)?, "revisions":c::all(conn,"SELECT * FROM decision_revisions WHERE decision_id=?1 AND project_id=?2 ORDER BY revision DESC",[&input.decision_id,&input.project_id])?}),
            )
        }
        "decisions:save" => save(conn, input),
        _ => Err(AppError::invalid("不支持的决策命令")),
    }
}
