use crate::{
    common as c,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const MAX_CANDIDATES: usize = 32;
const MAX_SYNC_PER_REQUEST: usize = 500;
const MAX_QUERY_CHARS: usize = 500;
const MAX_CONTENT_CHARS: usize = 3000;
const DEFAULT_TOKEN_BUDGET: usize = 1200;
// Keep the fallback bounded for small synthetic projects; live projects use BM25 plus vectors.
const MAX_LOCAL_FALLBACK_CHARS: usize = 12;
const QUERY_SYNONYM_GROUPS: &[&[&str]] = &[
    &[
        "关闭", "关掉", "退出", "终止", "关闭软件", "关掉软件", "退出程序", "退出软件", "进程终止",
    ],
    &["打开", "启动", "重启", "重新打开", "重新启动", "下次启动"],
    &["草稿", "未提交", "未保存", "临时编辑", "刚写的内容", "输入"],
];
const QUERY_SYNONYM_EXPANSIONS: &[&str] = &[
    "关闭软件", "退出程序", "进程终止", "重新启动", "下次启动", "未提交的草稿", "临时编辑", "刚写的内容",
];
const QUERY_CONTENT_MARKERS: &[&str] = &["草稿", "未提交", "未保存", "临时编辑", "刚写的内容", "输入"];

/// Expand a query only when it also refers to unsaved editable content.
fn expanded_queries(query: &str) -> Vec<String> {
    let mut result = vec![query.to_owned()];
    if !QUERY_CONTENT_MARKERS.iter().any(|phrase| query.contains(phrase)) {
        return result;
    }
    let matching_groups = QUERY_SYNONYM_GROUPS
        .iter()
        .filter(|group| group.iter().any(|phrase| query.contains(phrase)))
        .count();
    if matching_groups < 2 {
        return result;
    }
    for phrase in QUERY_SYNONYM_EXPANSIONS {
        let expanded = format!("{query} {phrase}");
        if expanded.chars().count() <= MAX_QUERY_CHARS {
            result.push(expanded);
        }
    }
    result
}

/// 生成引号安全的 trigram MATCH 表达式，过滤低于三个字符的片段。
fn fts_query(query: &str) -> Option<String> {
    let mut seen = HashSet::new();
    let terms = query
        .split_whitespace()
        .flat_map(|word| {
            let normalized: String = word
                .chars()
                .filter(|ch| ch.is_alphanumeric())
                .take(80)
                .collect();
            let chars: Vec<char> = normalized.chars().collect();
            if chars.len() < 3 {
                return Vec::new();
            }
            let mut grams = Vec::new();
            for window in chars.windows(3) {
                let gram: String = window.iter().collect();
                if seen.insert(gram.clone()) {
                    grams.push(format!("\"{}\"", gram.replace('"', "")));
                }
                if grams.len() >= 24 {
                    break;
                }
            }
            grams
        })
        .take(24)
        .collect::<Vec<_>>();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" OR "))
    }
}

/// 桌面端的检索请求；远程向量计算必须由显式用户授权触发。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetrieveInput {
    project_id: String,
    query: String,
    #[serde(default)]
    allow_remote_embedding: bool,
    #[serde(default = "default_token_budget")]
    token_budget: usize,
    #[serde(default = "default_top_k")]
    top_k: usize,
    #[serde(default)]
    task_id: Option<String>,
    #[serde(default)]
    source_types: Vec<String>,
}

/// 配置缺省时使用安全的有限查询预算。
fn default_token_budget() -> usize {
    DEFAULT_TOKEN_BUDGET
}
/// 默认最多返回六条相关历史。
fn default_top_k() -> usize {
    6
}

/// 从统一业务表中投影出来的待索引文本。
#[derive(Clone)]
struct SourceDocument {
    source_type: &'static str,
    source_id: String,
    title: String,
    content: String,
    fingerprint: String,
}

/// Rust FTS5 召回结果，向量缓存仅在模型名称匹配时传给 Python。
#[derive(Serialize)]
struct Candidate {
    doc_id: i64,
    source_type: String,
    source_id: String,
    title: String,
    content: String,
    content_hash: String,
    bm25_rank: Option<usize>,
    embedding: Option<Vec<f32>>,
}

/// Python 待缓存向量的受限格式。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewEmbedding {
    doc_id: i64,
    content_hash: String,
    embedding_model: String,
    embedding: Vec<f32>,
}

/// Python 检索子进程的返回封套。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkerEnvelope {
    ok: bool,
    result: Option<WorkerResult>,
}

/// Python 已按 Token 预算排序裁剪的检索结果。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkerResult {
    items: Vec<Value>,
    used_tokens: usize,
    token_budget: usize,
    new_embeddings: Vec<NewEmbedding>,
    usage: Value,
}

/// 将任务/交接/记忆内容做稳定 SHA-256 去重指纹。
fn content_hash(title: &str, body: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(title.as_bytes());
    hash.update([0]);
    hash.update(body.as_bytes());
    format!("{:x}", hash.finalize())
}

/// 限制索引到模型的文本大小，避免单条历史意外放大检索调用。
fn bounded_text(value: &str) -> String {
    value.chars().take(MAX_CONTENT_CHARS).collect()
}

/// 收集项目当前可检索的记忆、问题、决策、任务与交接快照。
fn collect_sources(
    conn: &Connection,
    project_id: &str,
    task_id: Option<&str>,
) -> AppResult<Vec<SourceDocument>> {
    let mut result = Vec::new();
    let all_tasks = c::all(
        conn,
        "SELECT id,title,description,scope,non_goals,acceptance,status FROM tasks WHERE project_id=?1 AND status NOT IN ('CANCELLED') ORDER BY updated_at DESC LIMIT 50",
        [project_id],
    )?;
    let current = if let Some(id) = task_id {
        c::task(conn, project_id, id)?;
        c::one(conn, "SELECT id,title,description,scope,non_goals,acceptance,status FROM tasks WHERE project_id=?1 AND id=?2", params![project_id,id])?
    } else {
        None
    };
    if let Some(row) = current {
        let title = format!("当前任务 · {}", row["title"].as_str().unwrap_or_default());
        let content = bounded_text(
            &[
                row["description"].as_str().unwrap_or_default().to_owned(),
                format!("允许范围：{}", row["scope"].as_str().unwrap_or_default()),
                format!("非目标：{}", row["non_goals"].as_str().unwrap_or_default()),
                format!(
                    "验收条件：{}",
                    row["acceptance"].as_str().unwrap_or_default()
                ),
            ]
            .into_iter()
            .filter(|v| !v.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        );
        if !row["description"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .is_empty()
            || !row["scope"].as_str().unwrap_or_default().trim().is_empty()
            || !row["non_goals"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .is_empty()
            || !row["acceptance"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .is_empty()
        {
            let source_id = row["id"].as_str().unwrap_or_default().to_owned();
            result.push(SourceDocument {
                source_type: "task",
                source_id,
                fingerprint: content_hash(&title, &content),
                title,
                content,
            });
        }
    }
    if let Some(memory) = c::one(conn, "SELECT constraints,key_directories,run_entry,data_location,next_step FROM project_memories WHERE project_id=?1", [project_id])? {
        let title = "项目记忆".to_owned();
        let content = ["constraints", "key_directories", "run_entry", "data_location", "next_step"]
            .iter().filter_map(|key| memory[*key].as_str().filter(|v| !v.trim().is_empty()))
            .collect::<Vec<_>>().join("\n");
        if !content.trim().is_empty() {
            let content = bounded_text(&content);
            result.push(SourceDocument {source_type:"memory", source_id:project_id.to_owned(), fingerprint:content_hash(&title,&content), title, content});
        }
    }
    for row in c::all(conn,"SELECT id,title,details FROM memory_issues WHERE project_id=?1 AND resolved=0 ORDER BY updated_at DESC LIMIT 50",[project_id])? {
        let title=row["title"].as_str().unwrap_or_default().to_owned();
        let content=bounded_text(row["details"].as_str().unwrap_or_default());
        result.push(SourceDocument {source_type:"issue",source_id:row["id"].as_str().unwrap_or_default().to_owned(),fingerprint:content_hash(&title,&content),title,content});
    }
    for row in c::all(conn,"SELECT id,title,conclusion,rationale,alternatives,impact FROM decisions WHERE project_id=?1 ORDER BY updated_at DESC LIMIT 100",[project_id])? {
        let title=row["title"].as_str().unwrap_or_default().to_owned();
        let content=bounded_text(&[
            row["conclusion"].as_str().unwrap_or_default(),row["rationale"].as_str().unwrap_or_default(),
            row["alternatives"].as_str().unwrap_or_default(),row["impact"].as_str().unwrap_or_default(),
        ].into_iter().filter(|v| !v.trim().is_empty()).collect::<Vec<_>>().join("\n"));
        result.push(SourceDocument {source_type:"decision",source_id:row["id"].as_str().unwrap_or_default().to_owned(),fingerprint:content_hash(&title,&content),title,content});
    }
    for row in all_tasks {
        let title = row["title"].as_str().unwrap_or_default().to_owned();
        let content = bounded_text(
            &[
                format!("状态：{}", row["status"].as_str().unwrap_or_default()),
                row["description"].as_str().unwrap_or_default().to_owned(),
                format!("允许范围：{}", row["scope"].as_str().unwrap_or_default()),
                format!("非目标：{}", row["non_goals"].as_str().unwrap_or_default()),
                format!(
                    "验收条件：{}",
                    row["acceptance"].as_str().unwrap_or_default()
                ),
            ]
            .into_iter()
            .filter(|v| !v.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        );
        result.push(SourceDocument {
            source_type: "task",
            source_id: row["id"].as_str().unwrap_or_default().to_owned(),
            fingerprint: content_hash(&title, &content),
            title,
            content,
        });
    }
    for row in c::all(conn,"SELECT id,task_id,body,created_at FROM handoff_snapshots WHERE project_id=?1 ORDER BY created_at DESC LIMIT 100",[project_id])? {
        let title=format!("交接快照 · {}",row["task_id"].as_str().unwrap_or_default());
        let content=bounded_text(row["body"].as_str().unwrap_or_default());
        result.push(SourceDocument {source_type:"snapshot",source_id:row["id"].as_str().unwrap_or_default().to_owned(),fingerprint:content_hash(&title,&content),title,content});
    }
    Ok(result)
}

/// 按来源增量同步索引，仅在摘要内容变化时写入；旧来源记录按项目清除。
fn sync_index(
    conn: &Connection,
    project_id: &str,
    sources: &[SourceDocument],
    task_id: Option<&str>,
) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    let mut seen = HashSet::new();
    let input_count = sources.len();
    for source in sources.iter().take(MAX_SYNC_PER_REQUEST) {
        seen.insert((source.source_type, source.source_id.as_str()));
        let existing:Option<(String,String)>=tx.query_row(
            "SELECT title,content_hash FROM search_documents WHERE project_id=?1 AND source_type=?2 AND source_id=?3",
            params![project_id,source.source_type,source.source_id],|row|Ok((row.get(0)?,row.get(1)?))).optional()?;
        if existing.is_some_and(|(title, hash)| title == source.title && hash == source.fingerprint)
        {
            continue;
        }
        tx.execute("INSERT INTO search_documents(project_id,source_type,source_id,title,content,content_hash,embedding_model,embedding_json,updated_at) VALUES(?1,?2,?3,?4,?5,?6,NULL,NULL,?7) ON CONFLICT(project_id,source_type,source_id) DO UPDATE SET title=excluded.title,content=excluded.content,content_hash=excluded.content_hash,embedding_model=NULL,embedding_json=NULL,updated_at=excluded.updated_at",
            params![project_id,source.source_type,source.source_id,source.title,source.content,source.fingerprint,c::now()])?;
    }
    let indexed = c::all(
        &tx,
        "SELECT doc_id,source_type,source_id FROM search_documents WHERE project_id=?1",
        [project_id],
    )?;
    for row in indexed {
        let source_type = row["source_type"].as_str().unwrap_or_default();
        let source_id = row["source_id"].as_str().unwrap_or_default();
        let always_kept = source_type == "memory"
            || (source_type == "task" && task_id.is_some_and(|id| id == source_id));
        if input_count <= MAX_SYNC_PER_REQUEST
            && !always_kept
            && !seen
                .iter()
                .any(|(kind, id)| *kind == source_type && *id == source_id)
        {
            tx.execute(
                "DELETE FROM search_documents WHERE doc_id=?1",
                [row["doc_id"].as_i64().unwrap_or_default()],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Recall FTS candidates and supplement short Chinese queries with local 2-gram matches.
fn recall(
    conn: &Connection,
    project_id: &str,
    query: &str,
    sources: &[SourceDocument],
    model: Option<&str>,
) -> AppResult<Vec<Candidate>> {
    let mut ranks = std::collections::HashMap::<i64, usize>::new();
    for query in expanded_queries(query) {
        if let Some(match_query) = fts_query(&query) {
            let mut stmt=conn.prepare("SELECT d.doc_id,bm25(search_documents_fts) AS score FROM search_documents_fts JOIN search_documents d ON d.doc_id=search_documents_fts.rowid WHERE search_documents_fts MATCH ?1 AND d.project_id=?2 ORDER BY score LIMIT ?3")?;
            for (index, row) in stmt
                .query_map(
                    params![match_query, project_id, MAX_CANDIDATES as i64],
                    |r| Ok(r.get::<_, i64>(0)?),
                )?
                .enumerate()
            {
                let id = row?;
                ranks.entry(id).and_modify(|rank| *rank = (*rank).min(index + 1)).or_insert(index + 1);
            }
        }
    }
    let mut rows: Vec<_> = ranks.into_iter().collect();
    rows.sort_by_key(|(id, rank)| (*rank, *id));
    let mut seen_ids: HashSet<i64> = rows.iter().map(|(id, _)| *id).collect();
    if query.chars().count() <= MAX_LOCAL_FALLBACK_CHARS {
        let compact = query
            .to_lowercase()
            .chars()
            .filter(|ch| !ch.is_whitespace())
            .collect::<Vec<_>>();
        let grams: HashSet<String> = if compact.len() >= 2 {
            compact.windows(2).map(|w| w.iter().collect()).collect()
        } else {
            compact.iter().map(|c| c.to_string()).collect()
        };
        let mut scored = Vec::new();
        for source in sources {
            let haystack = format!("{} {}", source.title, source.content).to_lowercase();
            let score = grams
                .iter()
                .filter(|gram| haystack.contains(gram.as_str()))
                .count();
            if score > 0 {
                if let Some(id)=conn.query_row("SELECT doc_id FROM search_documents WHERE project_id=?1 AND source_type=?2 AND source_id=?3",params![project_id,source.source_type,source.source_id],|r|r.get::<_,i64>(0)).optional()?{
                    if seen_ids.insert(id) {
                        scored.push((score,id));
                    }
                }
            }
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        rows.extend(
            scored
                .into_iter()
                .take(MAX_CANDIDATES.saturating_sub(rows.len()))
                .enumerate()
                .map(|(i, (_, id))| (id, i + 1)),
        );
    }
    let mut result = Vec::new();
    for (doc_id, rank) in rows {
        let row=c::one(conn,"SELECT doc_id,source_type,source_id,title,content,content_hash,embedding_model,embedding_json FROM search_documents WHERE doc_id=?1 AND project_id=?2",params![doc_id,project_id])?;
        let Some(row) = row else { continue };
        let embedding = if model.is_some() && row["embedding_model"].as_str() == model {
            row["embedding_json"]
                .as_str()
                .and_then(|raw| serde_json::from_str(raw).ok())
        } else {
            None
        };
        result.push(Candidate {
            doc_id,
            source_type: row["source_type"].as_str().unwrap_or_default().to_owned(),
            source_id: row["source_id"].as_str().unwrap_or_default().to_owned(),
            title: row["title"].as_str().unwrap_or_default().to_owned(),
            content: row["content"].as_str().unwrap_or_default().to_owned(),
            content_hash: row["content_hash"].as_str().unwrap_or_default().to_owned(),
            bm25_rank: Some(rank),
            embedding,
        });
    }
    Ok(result)
}

/// 验证 Python 向量仅能回写到内容未变的当前项目文档。
fn cache_embeddings(conn: &Connection, project_id: &str, items: &[NewEmbedding]) -> AppResult<()> {
    if items.is_empty() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    for item in items.iter().take(MAX_CANDIDATES) {
        if item.embedding.len() > 16384
            || item.embedding.iter().any(|v| !v.is_finite())
            || item.embedding_model.len() > 200
        {
            continue;
        }
        tx.execute("UPDATE search_documents SET embedding_model=?1,embedding_json=?2 WHERE doc_id=?3 AND project_id=?4 AND content_hash=?5",params![item.embedding_model,serde_json::to_string(&item.embedding)?,item.doc_id,project_id,item.content_hash])?;
    }
    tx.commit()?;
    Ok(())
}

/// 已在业务锁内完成索引同步和候选召回、待放锁排序的 Python 请求。
pub struct PreparedRetrieval {
    project_id: String,
    task_id: Option<String>,
    request: Value,
    top_k: usize,
    token_budget: usize,
}

impl PreparedRetrieval {
    /// 返回本次检索所属的项目标识。
    pub fn project_id(&self) -> &str {
        &self.project_id
    }

    /// 返回本次检索可选关联的任务标识。
    pub fn task_id(&self) -> Option<&str> {
        self.task_id.as_deref()
    }
}

/// 在 Service 锁内校验项目、同步当前来源并构造 Python 请求；不等待外部模型。
pub fn prepare(conn: &Connection, raw: Value) -> AppResult<PreparedRetrieval> {
    let mut input: RetrieveInput =
        serde_json::from_value(raw).map_err(|_| AppError::invalid("检索参数格式不正确"))?;
    c::id(&input.project_id)?;
    if let Some(task) = &input.task_id {
        c::id(task)?;
    }
    c::text(&mut input.query, 1, MAX_QUERY_CHARS)?;
    if !(64..=8000).contains(&input.token_budget) || !(1..=12).contains(&input.top_k) {
        return Err(AppError::invalid("检索预算或返回条数超出限制"));
    }
    let project_id = input.project_id.clone();
    c::project(conn, &project_id)?;
    let sources = collect_sources(conn, &project_id, input.task_id.as_deref())?;
    sync_index(conn, &project_id, &sources, input.task_id.as_deref())?;
    let model = std::env::var("PROJECTHUB_LOCAL_EMBEDDING_DIR")
        .ok()
        .map(|d| d.trim().to_owned())
        .filter(|d| !d.is_empty())
        .map(|dir| {
            std::env::var("PROJECTHUB_LOCAL_EMBEDDING_NAME")
                .ok()
                .map(|n| n.trim().to_owned())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| {
                    std::path::Path::new(&dir)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| format!("{n}-local"))
                        .unwrap_or_else(|| "bge-m3-local".to_owned())
                })
        })
        .or_else(|| {
            if input.allow_remote_embedding {
                std::env::var("PROJECTHUB_EMBEDDING_MODEL")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
            } else {
                None
            }
        });
    let mut documents = recall(conn, &project_id, &input.query, &sources, model.as_deref())?;
    if !input.source_types.is_empty() {
        let allowed: HashSet<&str> = ["memory", "issue", "decision", "task", "snapshot"].into_iter().collect();
        if input.source_types.iter().any(|kind| !allowed.contains(kind.as_str())) {
            return Err(AppError::invalid("检索来源类型无效"));
        }
        documents.retain(|doc| input.source_types.iter().any(|kind| kind == &doc.source_type));
    }
    let request = json!({"query":input.query,"allow_remote_embedding":input.allow_remote_embedding,
        "token_budget":input.token_budget,"top_k":input.top_k,"source_types":input.source_types,"documents":documents});
    Ok(PreparedRetrieval {
        project_id,
        task_id: input.task_id,
        request,
        top_k: input.top_k,
        token_budget: input.token_budget,
    })
}

/// 取出放锁交给 Python 子进程的纯 JSON 输入。
pub fn worker_request(prepared: &PreparedRetrieval) -> Value {
    prepared.request.clone()
}

/// 按项目、来源标识和内容哈希读取用户选中的短历史上下文。
pub(crate) fn load_selections(
    conn: &Connection,
    project_id: &str,
    selections: &[crate::ai_evidence::RetrievedSelection],
) -> AppResult<Vec<Value>> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for selection in selections.iter().take(6) {
        if !seen.insert((selection.source_type.as_str(), selection.source_id.as_str())) { continue; }
        let row = c::one(conn,
            "SELECT title,content,content_hash FROM search_documents WHERE project_id=?1 AND source_type=?2 AND source_id=?3",
            params![project_id,selection.source_type,selection.source_id])?;
        let Some(row)=row else { continue; };
        if row["content_hash"] != selection.content_hash { continue; }
        let content = row["content"].as_str().unwrap_or_default();
        result.push(json!({"source_type":selection.source_type,"title":row["title"],"content":content,"score":null}));
    }
    Ok(result)
}

/// 校验 Python 结果上限并只缓存内容哈希仍匹配的向量（兼容带 `{ok, result}` 封套与已解包结果）。
pub fn finish(conn: &Connection, prepared: PreparedRetrieval, raw: Value) -> AppResult<Value> {
    let output: WorkerResult = if raw.get("ok").is_some() {
        let envelope: WorkerEnvelope = serde_json::from_value(raw)
            .map_err(|_| AppError::new("AI_ERROR", "检索子进程返回格式无效"))?;
        if !envelope.ok {
            return Err(AppError::new("AI_ERROR", "检索子进程未能完成请求"));
        }
        envelope
            .result
            .ok_or_else(|| AppError::new("AI_ERROR", "检索子进程未返回结果"))?
    } else {
        serde_json::from_value(raw)
            .map_err(|_| AppError::new("AI_ERROR", "检索子进程返回格式无效"))?
    };
    if output.items.len() > prepared.top_k
        || output.token_budget != prepared.token_budget
        || output.used_tokens > prepared.token_budget
    {
        return Err(AppError::new(
            "AI_ERROR",
            "检索子进程结果超出条目数或 Token 预算",
        ));
    }
    cache_embeddings(conn, &prepared.project_id, &output.new_embeddings)?;
    Ok(
        json!({"items":output.items,"used_tokens":output.used_tokens,"token_budget":output.token_budget,"usage":output.usage}),
    )
}
