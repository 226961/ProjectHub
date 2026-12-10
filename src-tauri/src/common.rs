use crate::error::{AppError, AppResult};
use chrono::{SecondsFormat, Utc};
use rusqlite::{
    types::{Value as SqlValue, ValueRef},
    Connection, OptionalExtension, Params, Transaction, TransactionBehavior,
};
use serde_json::{json, Map, Value};
use uuid::Uuid;

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn new_id() -> String {
    Uuid::new_v4().to_string()
}
pub fn js_trim(value: &str) -> &str {
    value.trim_matches(|c:char|matches!(c,'\u{0009}'..='\u{000d}'|'\u{0020}'|'\u{00a0}'|'\u{1680}'|'\u{2000}'..='\u{200a}'|'\u{2028}'|'\u{2029}'|'\u{202f}'|'\u{205f}'|'\u{3000}'|'\u{feff}'))
}
pub fn text(value: &mut String, min: usize, max: usize) -> AppResult<()> {
    *value = js_trim(value).to_owned();
    let length = value.encode_utf16().count();
    if length < min || length > max {
        return Err(AppError::invalid("文字必填项或长度不符合要求"));
    }
    Ok(())
}
pub fn id(value: &str) -> AppResult<()> {
    let parsed = Uuid::parse_str(value).map_err(|_| AppError::invalid("标识格式不正确"))?;
    let bytes = parsed.as_bytes();
    let standard = value.len() == 36
        && [8, 13, 18, 23]
            .iter()
            .all(|&i| value.as_bytes().get(i) == Some(&b'-'));
    let valid = (1..=8).contains(&(bytes[6] >> 4)) && bytes[8] >> 6 == 2;
    if !standard
        || !(valid
            || value == "00000000-0000-0000-0000-000000000000"
            || value == "ffffffff-ffff-ffff-ffff-ffffffffffff")
    {
        return Err(AppError::invalid("标识格式不正确"));
    }
    Ok(())
}
pub fn revision(actual: i64, expected: Option<i64>) -> AppResult<()> {
    if expected != Some(actual) {
        return Err(AppError::new(
            "CONFLICT",
            "数据已更新。请关闭编辑后刷新，再重新核对；当前输入未丢弃。",
        ));
    }
    Ok(())
}
pub fn positive(value: i64) -> AppResult<()> {
    if !(1..=9_007_199_254_740_991).contains(&value) {
        return Err(AppError::invalid("修订号必须为正安全整数"));
    }
    Ok(())
}
pub fn row_json(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut value = Map::new();
    for (index, name) in row.as_ref().column_names().iter().enumerate() {
        let field = match row.get_ref(index)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(v) => json!(v),
            ValueRef::Real(v) => json!(v),
            ValueRef::Text(v) => Value::String(String::from_utf8_lossy(v).into_owned()),
            ValueRef::Blob(_) => {
                return Err(rusqlite::Error::InvalidColumnType(
                    index,
                    (*name).into(),
                    rusqlite::types::Type::Blob,
                ))
            }
        };
        value.insert((*name).into(), field);
    }
    Ok(Value::Object(value))
}
pub fn all<P: Params>(conn: &Connection, sql: &str, params: P) -> AppResult<Vec<Value>> {
    Ok(conn
        .prepare(sql)?
        .query_map(params, row_json)?
        .collect::<Result<Vec<_>, _>>()?)
}
pub fn one<P: Params>(conn: &Connection, sql: &str, params: P) -> AppResult<Option<Value>> {
    Ok(conn.query_row(sql, params, row_json).optional()?)
}
pub fn project(conn: &Connection, id: &str) -> AppResult<Value> {
    let mut value = one(conn, "SELECT * FROM projects WHERE id=?1", [id])?
        .ok_or_else(|| AppError::new("NOT_FOUND", "项目不存在，请刷新。"))?;
    value["tags"] = serde_json::from_str(value["tags"].as_str().unwrap_or("[]"))
        .map_err(|_| AppError::storage("项目标签数据损坏"))?;
    Ok(value)
}
/// 按记录标识和项目归属读取一行，统一处理跨项目访问和缺失记录。
pub fn owned_row(
    conn: &Connection,
    table: &str,
    project: &str,
    id: &str,
    code: &str,
    message: &str,
) -> AppResult<Value> {
    one(
        conn,
        &format!("SELECT * FROM {table} WHERE id=?1 AND project_id=?2"),
        [id, project],
    )?
    .ok_or_else(|| AppError::new(code, message))
}
pub fn task(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    owned_row(
        conn,
        "tasks",
        project,
        id,
        "BUSINESS_RULE",
        "任务必须属于同一项目。",
    )
}
pub fn phase(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    owned_row(
        conn,
        "project_phases",
        project,
        id,
        "BUSINESS_RULE",
        "阶段必须属于同一项目。",
    )
}
/// 转义 LIKE 查询中的通配符，同时保留字面搜索语义。
pub fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}
pub fn touch(conn: &Connection, project: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE projects SET revision=revision+1,updated_at=?1 WHERE id=?2",
        rusqlite::params![now(), project],
    )?;
    Ok(())
}
#[allow(clippy::too_many_arguments)]
pub fn history(
    conn: &Connection,
    request: &str,
    project: &str,
    entity_type: &str,
    entity_id: &str,
    action: &str,
    before: &Value,
    after: &Value,
    reason: &str,
) -> AppResult<()> {
    conn.execute("INSERT INTO activity_logs(id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",rusqlite::params![new_id(),project,entity_type,entity_id,action,if before.is_null(){None}else{Some(before.to_string())},if after.is_null(){None}else{Some(after.to_string())},reason,request,now()])?;
    Ok(())
}
/// 读取同一操作和规范化输入的回执；标识被其他输入使用时返回冲突，不执行写操作。
pub fn cached_mutation(conn: &Connection, operation: &str, input: &Value) -> AppResult<Option<Value>> {
    let request = input["request_id"]
        .as_str()
        .ok_or_else(|| AppError::invalid("缺少请求标识"))?;
    id(request)?;
    let cached: Option<(String, String, String)> = conn
        .query_row(
            "SELECT operation,payload,result FROM mutation_requests WHERE request_id=?1",
            [request],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if let Some((old_operation, payload, result)) = cached {
        let previous: Value =
            serde_json::from_str(&payload).map_err(|_| AppError::storage("请求回执数据损坏"))?;
        if old_operation != operation || previous != *input {
            return Err(AppError::new(
                "CONFLICT",
                "请求标识已用于其他内容。请以新操作重试。",
            ));
        }
        return serde_json::from_str(&result).map(Some).map_err(|_| AppError::storage("请求回执结果损坏"));
    }
    Ok(None)
}

/// 按连接、受限操作、请求号及归属只读查询写入回执，成功返回原保存结果，不执行写操作。
/// Allow receipt recovery only for supported operations. Snapshots and task transitions also check task ownership.
/// 不存在或归属不匹配返回 NOT_FOUND，非法操作返回 INVALID_INPUT，损坏回执返回 STORAGE_ERROR。
pub fn mutation_receipt(conn: &Connection, operation: &str, request_id: &str, project_id: &str, task_id: Option<&str>) -> AppResult<Value> {
    if !matches!(operation, "task.save" | "task.transition" | "requirement.save" | "memory.issue-save" | "memory.session-save" | "snapshot.save" | "context.save" | "project.status") {
        return Err(AppError::invalid("不允许查询此类回执"));
    }
    id(request_id)?;
    id(project_id)?;
    let cached: Option<(String, String, String)> = conn
        .query_row(
            "SELECT operation,payload,result FROM mutation_requests WHERE request_id=?1",
            [request_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (old_operation, payload, result) = cached.ok_or_else(|| AppError::new("NOT_FOUND", "未找到该请求的保存回执。"))?;
    if old_operation != operation {
        return Err(AppError::new("NOT_FOUND", "该请求不属于此类保存操作。"));
    }
    let previous: Value = serde_json::from_str(&payload).map_err(|_| AppError::storage("请求回执数据损坏"))?;
    if previous["project_id"].as_str() != Some(project_id) {
        return Err(AppError::new("NOT_FOUND", "该回执不属于当前项目。"));
    }
    if matches!(operation, "snapshot.save" | "task.transition") && previous["task_id"].as_str() != task_id {
        return Err(AppError::new("NOT_FOUND", "该回执不属于当前任务。"));
    }
    serde_json::from_str(&result).map_err(|_| AppError::storage("请求回执结果损坏"))
}

/// 在同一事务内处理幂等写入和回执；失败不会留下部分业务记录。
pub fn command<F>(conn: &mut Connection, operation: &str, input: &Value, action: F) -> AppResult<Value>
where F: FnOnce(&Transaction<'_>) -> AppResult<Value>,
{
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(result) = cached_mutation(&tx, operation, input)? {
        return Ok(result);
    }
    let result = action(&tx)?;
    tx.execute("INSERT INTO mutation_requests(request_id,operation,payload,result,created_at) VALUES (?1,?2,?3,?4,?5)",rusqlite::params![input["request_id"].as_str().unwrap(),operation,input.to_string(),result.to_string(),now()])?;
    tx.commit()?;
    Ok(result)
}
fn sql_fields(table: &str, row: &Value) -> AppResult<Vec<(String, SqlValue)>> {
    if ![
        "projects",
        "project_phases",
        "tasks",
        "requirements",
        "decisions",
    ]
    .contains(&table)
    {
        return Err(AppError::storage("不允许的内部数据表"));
    }
    row.as_object()
        .ok_or_else(|| AppError::storage("内部更新数据格式错误"))?
        .iter()
        .map(|(key, value)| {
            if key.is_empty() || !key.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
                return Err(AppError::storage("内部字段名无效"));
            }
            let v = match value {
                Value::Null => SqlValue::Null,
                Value::Bool(v) => SqlValue::Integer(i64::from(*v)),
                Value::Number(v) => SqlValue::Integer(
                    v.as_i64()
                        .ok_or_else(|| AppError::storage("内部数值无效"))?,
                ),
                Value::String(v) => SqlValue::Text(v.clone()),
                _ => return Err(AppError::storage("请先编码 JSON 列")),
            };
            Ok((key.clone(), v))
        })
        .collect()
}
pub fn insert(conn: &Connection, table: &str, row: &Value) -> AppResult<()> {
    let fields = sql_fields(table, row)?;
    let sql = format!(
        "INSERT INTO {table}({}) VALUES({})",
        fields
            .iter()
            .map(|(k, _)| k.as_str())
            .collect::<Vec<_>>()
            .join(","),
        vec!["?"; fields.len()].join(",")
    );
    conn.execute(
        &sql,
        rusqlite::params_from_iter(fields.iter().map(|(_, v)| v)),
    )?;
    Ok(())
}
pub fn update(conn: &Connection, table: &str, id: &str, row: &Value) -> AppResult<()> {
    let fields = sql_fields(table, row)?;
    let sql = format!(
        "UPDATE {table} SET {},revision=revision+1,updated_at=? WHERE id=?",
        fields
            .iter()
            .map(|(k, _)| format!("{k}=?"))
            .collect::<Vec<_>>()
            .join(",")
    );
    let mut values: Vec<_> = fields.into_iter().map(|(_, v)| v).collect();
    values.push(SqlValue::Text(now()));
    values.push(SqlValue::Text(id.into()));
    conn.execute(&sql, rusqlite::params_from_iter(values))?;
    Ok(())
}

// serde structs accept positional arrays; the existing strict Zod objects do not.
pub fn object<T: serde::de::DeserializeOwned>(input: Value) -> AppResult<T> {
    if !input.is_object() {
        return Err(AppError::invalid("输入必须为对象"));
    }
    Ok(serde_json::from_value(input)?)
}
fn numeric(value: Value) -> Result<i64, &'static str> {
    if let Some(n) = value.as_i64() {
        if (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&n) {
            return Ok(n);
        }
    }
    if let Some(n) = value.as_f64() {
        if n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991_f64 {
            return Ok(n as i64);
        }
    }
    Err("必须为安全整数")
}
pub fn integer<'de, D: serde::Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    use serde::Deserialize;
    numeric(Value::deserialize(d)?).map_err(serde::de::Error::custom)
}
pub fn optional_integer<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    use serde::Deserialize;
    Option::<Value>::deserialize(d)?
        .map(numeric)
        .transpose()
        .map_err(serde::de::Error::custom)
}
