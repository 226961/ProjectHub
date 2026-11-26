use crate::{common as c, context, database::SCHEMA_VERSION, error::{AppError, AppResult}, plan_exchange};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Map, Value};

const MAX_DATA_BYTES: usize = 32 * 1024 * 1024;
const MAX_ROWS: usize = 10_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExportInput {
    project_id: String,
    purpose: String,
    format: String,
    #[serde(default)]
    record_id: Option<String>,
}

/// 读取单个项目的一致性视图并生成导出字节，不写入业务数据。
pub fn export(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let input: ExportInput = c::object(raw)?;
    c::id(&input.project_id)?;
    if !["SUMMARY", "DATA", "PLAN", "CONTEXT", "CLOSEOUT"].contains(&input.purpose.as_str())
        || !["JSON", "MARKDOWN"].contains(&input.format.as_str())
    {
        return Err(AppError::invalid("不支持的导出用途或格式。"));
    }
    let saved = matches!(input.purpose.as_str(), "CONTEXT" | "CLOSEOUT");
    if saved != input.record_id.is_some() {
        return Err(AppError::invalid("仅历史快照导出接受已保存记录标识。"));
    }
    if let Some(id) = &input.record_id { c::id(id)?; }
    let tx = conn.transaction()?;
    let project = c::project(&tx, &input.project_id)?;
    let mut metadata = json!({"purpose":input.purpose,"generated_at":c::now(),"source_revision":project["revision"],"schema_version":SCHEMA_VERSION,"project_id":input.project_id,"omitted":[]});
    let (format, data) = match input.purpose.as_str() {
        "PLAN" => ("projecthub.plan", plan_exchange::export_data(&tx, &input.project_id)?),
        "DATA" => {
            metadata["excluded"] = json!(["global_settings", "mutation_request_cache", "external_file_contents"]);
            ("projecthub.data", json!(records(&tx, &input.project_id)?))
        }
        "SUMMARY" => {
            let draft = context::draft(&tx, &input.project_id)?;
            metadata["omitted"] = json!(["仅包含续接所需的范围；正文标注已知截断"]);
            ("projecthub.summary", draft)
        }
        purpose => {
            let sql = if purpose == "CONTEXT" {"SELECT * FROM context_snapshots WHERE id=?1 AND project_id=?2"} else {"SELECT * FROM closeout_records WHERE id=?1 AND project_id=?2"};
            let row = c::one(&tx, sql, params![input.record_id, input.project_id])?
                .ok_or_else(|| AppError::new("NOT_FOUND", "快照不存在或不属于此项目。"))?;
            metadata["source_revision"] = row["source_revision"].clone();
            metadata["record_id"] = row["id"].clone();
            if purpose == "CONTEXT" && row["body"].as_str().is_some_and(|body| body.contains("省略")) {
                metadata["omitted"] = json!(["正文包含省略说明"]);
            }
            (if purpose == "CONTEXT" {"projecthub.context"} else {"projecthub.closeout"}, row)
        }
    };
    let bundle = json!({"format":format,"format_version":1,"metadata":metadata,"data":data});
    let content = if input.format == "JSON" {
        serialize(&bundle)?
    } else if saved {
        // 已保存正文逐字保留；导出头部补齐与 JSON 一致的格式及来源元信息。
        let metadata=&bundle["metadata"];
        format!("<!-- {} v{} | generated_at: {} | source_revision: {} | schema_version: {} | project_id: {} | record_id: {} | omitted: {} -->\n\n{}",
            bundle["format"].as_str().unwrap_or_default(),bundle["format_version"],metadata["generated_at"].as_str().unwrap_or_default(),
            metadata["source_revision"],metadata["schema_version"],metadata["project_id"].as_str().unwrap_or_default(),
            metadata["record_id"].as_str().unwrap_or_default(),metadata["omitted"],bundle["data"]["body"].as_str().ok_or_else(||AppError::storage("快照正文损坏。"))?)
    } else if input.purpose == "PLAN" {
        plan_exchange::markdown(&serialize(&bundle)?)
    } else if input.purpose == "SUMMARY" {
        format!("<!-- projecthub.summary v1 | generated_at: {} | source_revision: {} | schema_version: {} | scope: recovery summary -->\n\n{}", bundle["metadata"]["generated_at"].as_str().unwrap_or_default(),project["revision"],SCHEMA_VERSION,bundle["data"]["body"].as_str().unwrap_or_default())
    } else {
        // 四反引号围栏与计划模板区别开；JSON 字符串内换行不会结束围栏。
        format!("# ProjectHub 项目数据快照\n\n业务记录及引用，不是可恢复的数据库备份。\n\n````json\n{}\n````\n",serialize(&bundle)?)
    };
    let limit = if input.purpose == "PLAN" {plan_exchange::MAX_PLAN_BYTES as usize} else {MAX_DATA_BYTES};
    if content.len()>limit { return Err(AppError::new("BUSINESS_RULE","导出内容超过体积上限，未生成文件。")); }
    tx.commit()?;
    Ok(json!({"purpose":input.purpose,"format":input.format,"content":content}))
}

/// 序列化导出包，保留 UTF-8 与 JSON 中的多行字段。
fn serialize(bundle:&Value)->AppResult<String> { Ok(serde_json::to_string_pretty(bundle)?) }

/// 取该项目全部业务记录。超出行数或体积上限时拒绝整份导出，不生成断裂关系。
fn records(conn:&Connection, project:&str) -> AppResult<Map<String,Value>> {
    let queries = [
        ("projects", "SELECT * FROM projects WHERE id=?1 ORDER BY rowid"),
        ("project_phases", "SELECT * FROM project_phases WHERE project_id=?1 ORDER BY rowid"),
        ("tasks", "SELECT * FROM tasks WHERE project_id=?1 ORDER BY rowid"),
        ("requirements", "SELECT * FROM requirements WHERE project_id=?1 ORDER BY rowid"),
        ("activity_logs", "SELECT * FROM activity_logs WHERE project_id=?1 ORDER BY rowid"),
        ("handoff_snapshots", "SELECT * FROM handoff_snapshots WHERE project_id=?1 ORDER BY rowid"),
        ("executions", "SELECT * FROM executions WHERE project_id=?1 ORDER BY rowid"),
        ("verifications", "SELECT v.* FROM verifications v JOIN executions e ON e.id=v.execution_id WHERE e.project_id=?1 ORDER BY v.rowid"),
        ("verification_resolutions", "SELECT r.* FROM verification_resolutions r JOIN verifications v ON v.id=r.failed_id JOIN executions e ON e.id=v.execution_id WHERE e.project_id=?1 ORDER BY r.rowid"),
        ("acceptances", "SELECT a.* FROM acceptances a JOIN executions e ON e.id=a.execution_id WHERE e.project_id=?1 ORDER BY a.rowid"),
        ("decisions", "SELECT * FROM decisions WHERE project_id=?1 ORDER BY rowid"),
        ("decision_revisions", "SELECT * FROM decision_revisions WHERE project_id=?1 ORDER BY rowid"),
        ("project_memories", "SELECT * FROM project_memories WHERE project_id=?1 ORDER BY rowid"),
        ("project_memory_revisions", "SELECT * FROM project_memory_revisions WHERE project_id=?1 ORDER BY rowid"),
        ("memory_issues", "SELECT * FROM memory_issues WHERE project_id=?1 ORDER BY rowid"),
        ("session_indexes", "SELECT * FROM session_indexes WHERE project_id=?1 ORDER BY rowid"),
        ("context_snapshots", "SELECT * FROM context_snapshots WHERE project_id=?1 ORDER BY rowid"),
        ("git_evidence_snapshots", "SELECT * FROM git_evidence_snapshots WHERE project_id=?1 ORDER BY rowid"),
        ("git_evidence_reviews", "SELECT * FROM git_evidence_reviews WHERE project_id=?1 ORDER BY rowid"),
        ("verification_file_fingerprints", "SELECT * FROM verification_file_fingerprints WHERE project_id=?1 ORDER BY rowid"),
        ("execution_commits", "SELECT * FROM execution_commits WHERE project_id=?1 ORDER BY rowid"),
        ("verification_relations", "SELECT * FROM verification_relations WHERE project_id=?1 ORDER BY rowid"),
        ("key_paths", "SELECT * FROM key_paths WHERE project_id=?1 ORDER BY rowid"),
        ("closeout_records", "SELECT * FROM closeout_records WHERE project_id=?1 ORDER BY rowid"),
        ("plan_imports", "SELECT * FROM plan_imports WHERE project_id=?1 ORDER BY rowid"),
    ];
    let mut result=Map::new();
    let mut bytes=0;
    for (table,sql) in queries {
        let mut query=conn.prepare(sql)?;
        let mut rows=Vec::new();
        for row in query.query_map([project],c::row_json)? {
            let row=row?;
            bytes+=serde_json::to_vec(&row)?.len();
            if rows.len()>=MAX_ROWS || bytes>MAX_DATA_BYTES { return Err(AppError::new("BUSINESS_RULE", format!("{table} 超出完整快照上限，未生成文件。"))); }
            rows.push(row);
        }
        result.insert(table.into(),Value::Array(rows));
    }
    Ok(result)
}
