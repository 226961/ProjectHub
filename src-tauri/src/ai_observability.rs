use crate::{
    common as c,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};

/// 单次 AI 子进程调用的可观测性记录（仅统计用量、耗时与有限状态，不存密钥或提示词原文）。
pub struct AiCallRecord<'a> {
    pub project_id: Option<&'a str>,
    pub task_id: Option<&'a str>,
    pub call_type: &'a str,
    pub mode_or_verdict: Option<&'a str>,
    pub model: Option<&'a str>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub latency_ms: i64,
    pub schema_retried: bool,
    pub retrieved_count: i64,
    pub success: bool,
    pub error_code: Option<&'a str>,
}

/// 统计查询参数；不传或传 null 时返回全局统计。
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct StatsQuery {
    #[serde(default)]
    project_id: Option<String>,
}

fn trim_opt(value: Option<&str>, max_chars: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(max_chars).collect())
}

/// 写入一条 AI 调用观测日志；要求调用方已在数据库锁内。
pub fn record(conn: &Connection, entry: &AiCallRecord<'_>) -> AppResult<String> {
    if !["CHECK_EVIDENCE", "RETRIEVE_CONTEXT"].contains(&entry.call_type) {
        return Err(AppError::invalid("AI 调用类型无效"));
    }
    let id = c::new_id();
    let created_at = c::now();
    let mode_or_verdict = trim_opt(entry.mode_or_verdict, 64);
    let model = trim_opt(entry.model, 200);
    let error_code = trim_opt(entry.error_code, 64);
    conn.execute(
        "INSERT INTO ai_call_logs(
            id, project_id, task_id, call_type, mode_or_verdict, model,
            input_tokens, output_tokens, latency_ms, schema_retried,
            retrieved_count, success, error_code, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            id,
            entry.project_id,
            entry.task_id,
            entry.call_type,
            mode_or_verdict,
            model,
            entry.input_tokens.max(0),
            entry.output_tokens.max(0),
            entry.latency_ms.max(0),
            i64::from(entry.schema_retried),
            entry.retrieved_count.max(0),
            i64::from(entry.success),
            error_code,
            created_at,
        ],
    )?;
    Ok(id)
}

/// 尽力写入观测日志：记录失败仅打印标准错误，不阻塞正常核对或检索流程。
pub fn record_best_effort(conn: &Connection, entry: &AiCallRecord<'_>) {
    if let Err(err) = record(conn, entry) {
        eprintln!("AI 调用观测日志写入失败（已忽略，不影响业务）：{err}");
    }
}

/// 聚合查询 AI 调用可观测性指标与最近调用摘要。
pub fn summary(conn: &Connection, raw: Value) -> AppResult<Value> {
    let query: StatsQuery = if raw.is_null() {
        StatsQuery::default()
    } else {
        serde_json::from_value(raw).map_err(|_| AppError::invalid("AI 统计查询参数格式不正确"))?
    };
    if let Some(pid) = &query.project_id {
        c::id(pid)?;
    }
    let filter_project = query.project_id.as_deref();

    let (
        total_calls,
        success_calls,
        failed_calls,
        check_calls,
        check_first_pass,
        retrieve_calls,
        hybrid_calls,
        bm25_fallback_calls,
        total_input_tokens,
        total_output_tokens,
        avg_latency_ms,
    ): (i64, i64, i64, i64, i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
        "SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN call_type = 'CHECK_EVIDENCE' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN call_type = 'CHECK_EVIDENCE' AND success = 1 AND schema_retried = 0 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN call_type = 'RETRIEVE_CONTEXT' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN call_type = 'RETRIEVE_CONTEXT' AND success = 1 AND mode_or_verdict = 'HYBRID' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN call_type = 'RETRIEVE_CONTEXT' AND success = 1 AND mode_or_verdict = 'BM25_ONLY' THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(input_tokens), 0),
            COALESCE(SUM(output_tokens), 0),
            COALESCE(CAST(ROUND(AVG(CASE WHEN success = 1 THEN latency_ms END)) AS INTEGER), 0)
        FROM ai_call_logs
        WHERE (?1 IS NULL OR project_id = ?1)",
        params![filter_project],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(7)?,
                row.get(8)?,
                row.get(9)?,
                row.get(10)?,
            ))
        },
    )?;

    let check_success_calls: i64 = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN call_type = 'CHECK_EVIDENCE' AND success = 1 THEN 1 ELSE 0 END), 0)
         FROM ai_call_logs WHERE (?1 IS NULL OR project_id = ?1)",
        params![filter_project],
        |row| row.get(0),
    )?;
    let schema_first_pass_rate = if check_success_calls > 0 {
        ((check_first_pass as f64) / (check_success_calls as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    let recent = c::all(
        conn,
        "SELECT id, project_id, task_id, call_type, mode_or_verdict, model,
                input_tokens, output_tokens, latency_ms, schema_retried,
                retrieved_count, success, error_code, created_at
         FROM ai_call_logs
         WHERE (?1 IS NULL OR project_id = ?1)
         ORDER BY created_at DESC, rowid DESC
         LIMIT 10",
        params![filter_project],
    )?;

    Ok(json!({
        "total_calls": total_calls,
        "success_calls": success_calls,
        "failed_calls": failed_calls,
        "check_calls": check_calls,
        "check_first_pass_rate": schema_first_pass_rate,
        "retrieve_calls": retrieve_calls,
        "hybrid_calls": hybrid_calls,
        "bm25_fallback_calls": bm25_fallback_calls,
        "total_input_tokens": total_input_tokens,
        "total_output_tokens": total_output_tokens,
        "avg_latency_ms": avg_latency_ms,
        "recent": recent,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use tempfile::TempDir;

    #[test]
    fn records_and_aggregates_ai_observability_logs() {
        let dir = TempDir::new().unwrap();
        let db = Database::open(&dir.path().join("projecthub.db")).unwrap();
        let conn = db.connection().unwrap();
        let now = c::now();
        conn.execute(
            "INSERT INTO projects(id,name,status,created_at,updated_at) VALUES('p1','测试','ACTIVE',?1,?1)",
            params![now],
        )
        .unwrap();

        record(
            conn,
            &AiCallRecord {
                project_id: Some("p1"),
                task_id: Some("t1"),
                call_type: "CHECK_EVIDENCE",
                mode_or_verdict: Some("PASS"),
                model: Some("deepseek-chat"),
                input_tokens: 300,
                output_tokens: 80,
                latency_ms: 1200,
                schema_retried: false,
                retrieved_count: 3,
                success: true,
                error_code: None,
            },
        )
        .unwrap();

        record(
            conn,
            &AiCallRecord {
                project_id: Some("p1"),
                task_id: Some("t1"),
                call_type: "CHECK_EVIDENCE",
                mode_or_verdict: Some("GAP"),
                model: Some("deepseek-chat"),
                input_tokens: 450,
                output_tokens: 120,
                latency_ms: 1800,
                schema_retried: true,
                retrieved_count: 2,
                success: true,
                error_code: None,
            },
        )
        .unwrap();

        record(
            conn,
            &AiCallRecord {
                project_id: Some("p1"),
                task_id: None,
                call_type: "RETRIEVE_CONTEXT",
                mode_or_verdict: Some("BM25_ONLY"),
                model: None,
                input_tokens: 0,
                output_tokens: 0,
                latency_ms: 600,
                schema_retried: false,
                retrieved_count: 4,
                success: true,
                error_code: None,
            },
        )
        .unwrap();

        record(
            conn,
            &AiCallRecord {
                project_id: Some("p1"),
                task_id: Some("t2"),
                call_type: "CHECK_EVIDENCE",
                mode_or_verdict: None,
                model: None,
                input_tokens: 0,
                output_tokens: 0,
                latency_ms: 0,
                schema_retried: false,
                retrieved_count: 0,
                success: false,
                error_code: Some("AI_TIMEOUT"),
            },
        )
        .unwrap();

        let stats = summary(conn, Value::Null).unwrap();
        assert_eq!(stats["total_calls"], 4);
        assert_eq!(stats["success_calls"], 3);
        assert_eq!(stats["failed_calls"], 1);
        assert_eq!(stats["check_calls"], 3);
        assert_eq!(stats["check_first_pass_rate"], 50.0);
        assert_eq!(stats["retrieve_calls"], 1);
        assert_eq!(stats["hybrid_calls"], 0);
        assert_eq!(stats["bm25_fallback_calls"], 1);
        assert_eq!(stats["total_input_tokens"], 750);
        assert_eq!(stats["total_output_tokens"], 200);
        assert_eq!(stats["avg_latency_ms"], 1200);
        assert_eq!(stats["recent"].as_array().unwrap().len(), 4);
    }
}
