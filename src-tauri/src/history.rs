use crate::{
    common as c,
    error::{AppError, AppResult},
};
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};
use serde::Deserialize;
use serde_json::{json, Value};

/// 项目列表、详情与历史待验收查询共用的前置条件；`t` 为任务表别名。
pub const PENDING_TASK: &str = "t.status='VERIFIED' AND EXISTS (
 SELECT 1 FROM executions ce WHERE ce.id=t.current_execution_id
 AND ce.project_id=t.project_id AND ce.task_id=t.id AND ce.work_epoch=t.work_epoch AND ce.outcome='SUCCESS'
 AND EXISTS (SELECT 1 FROM verifications v WHERE v.execution_id=ce.id AND v.passed=1 AND v.covers_scope=1 AND v.state=ce.state)
 AND NOT EXISTS (SELECT 1 FROM verifications f WHERE f.execution_id=ce.id AND f.passed=0
   AND NOT EXISTS (SELECT 1 FROM verification_resolutions r JOIN verifications v ON v.id=r.passed_id
     WHERE r.failed_id=f.id AND v.execution_id=ce.id AND v.passed=1 AND v.state=ce.state AND (v.covers_scope=1 OR v.scope=f.scope)))
 AND NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.execution_id=ce.id AND a.passed=1))";
fn one() -> i64 {
    1
}
fn fifty() -> i64 {
    50
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    keyword: String,
    #[serde(default)]
    outcome: Option<String>,
    #[serde(default)]
    from_time: Option<String>,
    #[serde(default)]
    to_time: Option<String>,
    #[serde(default = "one", deserialize_with = "c::integer")]
    page: i64,
    #[serde(default = "fifty", deserialize_with = "c::integer")]
    page_size: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskQuery {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    phase_id: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    keyword: String,
    #[serde(default = "one", deserialize_with = "c::integer")]
    page: i64,
    #[serde(default = "fifty", deserialize_with = "c::integer")]
    page_size: i64,
}
fn tasks(conn: &Connection, input: Value) -> AppResult<Value> {
    let mut q: TaskQuery = c::object(input)?;
    c::positive(q.page)?;
    if !(1..=100).contains(&q.page_size) {
        return Err(AppError::invalid("每页条数必须为 1～100"));
    }
    c::text(&mut q.keyword, 0, 1000)?;
    if let Some(project) = &q.project_id {
        c::id(project)?;
        c::project(conn, project)?;
    }
    if let Some(phase) = &q.phase_id {
        c::id(phase)?;
        if let Some(project) = &q.project_id {
            c::phase(conn, project, phase)?;
        } else if c::one(conn, "SELECT id FROM project_phases WHERE id=?1", [phase])?.is_none() {
            return Err(AppError::new("NOT_FOUND", "阶段不存在"));
        }
    }
    if q.status.as_ref().is_some_and(|status| {
        ![
            "PLANNED",
            "IN_PROGRESS",
            "BLOCKED",
            "DEFERRED",
            "CANCELLED",
            "IMPLEMENTED",
            "VERIFIED",
            "ACCEPTED",
        ]
        .contains(&status.as_str())
    }) {
        return Err(AppError::invalid("任务状态无效"));
    }
    let literal = c::escape_like(&q.keyword);
    let mut values: Vec<SqlValue> = vec![
        q.project_id.map_or(SqlValue::Null, SqlValue::Text),
        q.phase_id.map_or(SqlValue::Null, SqlValue::Text),
        q.status.map_or(SqlValue::Null, SqlValue::Text),
        SqlValue::Text(q.keyword),
        SqlValue::Text(format!("%{literal}%")),
    ];
    // Tasks are searchable even when they have no execution; phases are optional.
    let source = "FROM tasks t JOIN projects p ON p.id=t.project_id
        LEFT JOIN project_phases ph ON ph.id=t.phase_id AND ph.project_id=t.project_id
        WHERE (?1 IS NULL OR t.project_id=?1) AND (?2 IS NULL OR t.phase_id=?2)
        AND (?3 IS NULL OR t.status=?3)
        AND (?4='' OR t.title LIKE ?5 ESCAPE '\\' OR t.description LIKE ?5 ESCAPE '\\')";
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) {source}"),
        params_from_iter(values.iter()),
        |row| row.get(0),
    )?;
    let offset = (q.page - 1)
        .checked_mul(q.page_size)
        .ok_or_else(|| AppError::invalid("页码超出范围"))?;
    values.push(SqlValue::Integer(q.page_size));
    values.push(SqlValue::Integer(offset));
    let items = c::all(conn,
        &format!("SELECT t.*,p.name AS project_name,ph.name AS phase_name {source} ORDER BY t.updated_at DESC,t.rowid DESC LIMIT ?6 OFFSET ?7"),
        params_from_iter(values.iter()),
    )?;
    Ok(json!({"items":items,"total":total,"page":q.page,"page_size":q.page_size}))
}
fn time(value: &Option<String>) -> AppResult<Option<String>> {
    value
        .as_ref()
        .map(|text| {
            DateTime::parse_from_rfc3339(text)
                .map(|date| {
                    date.with_timezone(&Utc)
                        .to_rfc3339_opts(SecondsFormat::Millis, true)
                })
                .map_err(|_| AppError::invalid("时间必须为带时区的 ISO 日期"))
        })
        .transpose()
}
/// Read validation, count and page from one SQLite snapshot.
pub fn dispatch(conn: &Connection, channel: &str, input: Value) -> AppResult<Value> {
    let tx = conn.unchecked_transaction()?;
    let value = if channel == "history:tasks" {
        tasks(&tx, input)?
    } else {
        executions(&tx, channel, input)?
    };
    tx.commit()?;
    Ok(value)
}

/// Read one page from the already-open history transaction.
fn executions(conn: &Connection, channel: &str, input: Value) -> AppResult<Value> {
    let pending = match channel {
        "history:executions" => false,
        "history:pending-acceptance" => true,
        _ => return Err(AppError::invalid("不支持的历史查询")),
    };
    if pending && input.get("outcome").is_some() {
        return Err(AppError::invalid("待验收不接受执行结果筛选"));
    }
    let mut q: Query = c::object(input)?;
    c::positive(q.page)?;
    if !(1..=100).contains(&q.page_size) {
        return Err(AppError::invalid("每页条数必须为 1～100"));
    }
    c::text(&mut q.keyword, 0, 1000)?;
    if let Some(p) = &q.project_id {
        c::id(p)?;
        c::project(conn, p)?;
    }
    if let Some(t) = &q.task_id {
        c::id(t)?;
        if let Some(p) = &q.project_id {
            c::task(conn, p, t)?;
        } else if c::one(conn, "SELECT id FROM tasks WHERE id=?1", [t])?.is_none() {
            return Err(AppError::new("NOT_FOUND", "任务不存在"));
        }
    }
    if q.outcome
        .as_ref()
        .is_some_and(|o| !["SUCCESS", "FAILED", "INTERRUPTED"].contains(&o.as_str()))
    {
        return Err(AppError::invalid("执行结果无效"));
    }
    let start = time(&q.from_time)?;
    let end = time(&q.to_time)?;
    if start
        .as_ref()
        .zip(end.as_ref())
        .is_some_and(|(s, e)| s >= e)
    {
        return Err(AppError::invalid("结束时间必须晚于开始时间"));
    }
    let literal = c::escape_like(&q.keyword);
    let mut values: Vec<SqlValue> = vec![
        q.project_id.clone().map_or(SqlValue::Null, SqlValue::Text),
        q.task_id.clone().map_or(SqlValue::Null, SqlValue::Text),
        SqlValue::Text(q.keyword),
        SqlValue::Text(format!("%{literal}%")),
        q.outcome.map_or(SqlValue::Null, SqlValue::Text),
        start.map_or(SqlValue::Null, SqlValue::Text),
        end.map_or(SqlValue::Null, SqlValue::Text),
    ];
    let mut source=String::from("FROM executions e JOIN tasks t ON t.id=e.task_id AND t.project_id=e.project_id JOIN projects p ON p.id=e.project_id WHERE (?1 IS NULL OR p.id=?1) AND (?2 IS NULL OR t.id=?2)
  AND (?3='' OR t.title LIKE ?4 ESCAPE '\\' OR e.summary LIKE ?4 ESCAPE '\\') AND (?5 IS NULL OR e.outcome=?5)
  AND (?6 IS NULL OR e.created_at>=?6) AND (?7 IS NULL OR e.created_at<?7)");
    if pending {
        source.push_str(" AND e.id=t.current_execution_id AND ");
        source.push_str(PENDING_TASK);
    }
    let total: i64 = conn.query_row(
        &format!("SELECT count(*) {source}"),
        params_from_iter(values.iter()),
        |r| r.get(0),
    )?;
    let offset = (q.page - 1)
        .checked_mul(q.page_size)
        .ok_or_else(|| AppError::invalid("页码超出范围"))?;
    values.push(SqlValue::Integer(q.page_size));
    values.push(SqlValue::Integer(offset));
    let items=c::all(conn,&format!("SELECT e.*,p.name AS project_name,t.title AS task_title,t.status AS task_status,t.work_epoch AS current_work_epoch,t.current_execution_id {source} ORDER BY e.created_at DESC,e.rowid DESC LIMIT ?8 OFFSET ?9"),params_from_iter(values.iter()))?;
    Ok(json!({"items":items,"total":total,"page":q.page,"page_size":q.page_size}))
}
