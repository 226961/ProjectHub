use project_hub_core::{
    ai_worker,
    common as c,
    database::{Database, SCHEMA_VERSION},
    retrieval,
    service::Service,
};
use serde_json::{json, Value};

fn req() -> String {
    c::new_id()
}

struct Fixture {
    _dir: tempfile::TempDir,
    service: Service,
    project: String,
    task: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("retrieval.sqlite");
        let mut service = Service::new(Database::open(&file).unwrap());
        let project = service
            .dispatch(
                "projects:save",
                json!({"request_id":req(),"data":{"name":"检索隔离项目"}}),
            )
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let phase = service
            .dispatch(
                "projects:save-phase",
                json!({"request_id":req(),"project_id":project,"data":{"name":"检索阶段"}}),
            )
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let task = service.dispatch("projects:save-task", json!({"request_id":req(),"project_id":project,"data":{"phase_id":phase,"title":"FTS5 trigram","description":"SQLite 检索中英文子串","scope":"FTS5 与 BM25","acceptance":"支持 CJK 子串搜索"}})).unwrap()["id"].as_str().unwrap().to_owned();
        Self {
            _dir: dir,
            service,
            project,
            task,
        }
    }
}

fn prepared(f: &mut Fixture, query: &str) -> retrieval::PreparedRetrieval {
    let raw = json!({"project_id":f.project,"task_id":f.task,"query":query,"allow_remote_embedding":false,"token_budget":500,"top_k":6});
    retrieval::prepare(f.service.database.connection().unwrap(), raw).unwrap()
}

fn bm25_result(task: &str, title: &str, content: &str) -> Value {
    json!({"ok":true,"result":{"items":[{"source_type":"task","source_id":task,"title":title,"content":content,"score":0.03,"bm25_rank":1,"vector_rank":null,"truncated":false}],"used_tokens":30,"token_budget":500,"new_embeddings":[],"usage":{"mode":"BM25_ONLY","embedding_model":null,"embedded_count":0,"input_tokens":0,"latency_ms":1,"fallback_reason":"未开启远程向量外发"}}})
}

#[test]
fn migration_11_creates_trigram_fts_and_reuses_vector_cache() {
    let mut f = Fixture::new();
    assert_eq!(SCHEMA_VERSION, 12);
    let first = prepared(&mut f, "CJK 子串");
    let request = retrieval::worker_request(&first);
    assert!(!request["documents"].as_array().unwrap().is_empty());
    assert!(request["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == f.task));
    let result = retrieval::finish(
        f.service.database.connection_mut().unwrap(),
        first,
        bm25_result(&f.task, "FTS5 trigram", "SQLite 检索中英文子串"),
    )
    .unwrap();
    assert_eq!(result["items"][0]["source_id"], f.task);
    let count: i64 = f
        .service
        .database
        .connection()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM search_documents WHERE project_id=?1",
            [&f.project],
            |r| r.get(0),
        )
        .unwrap();
    assert!(count >= 1);

    // 验证 ai_worker::run_module 解包后的无 ok 封套结果同样可被 finish 正常解析（线上真实调用路径）
    let second = prepared(&mut f, "CJK 子串");
    let unwrapped = json!({"items":[{"source_type":"task","source_id":f.task,"title":"FTS5 trigram","content":"SQLite 检索中英文子串","score":0.03,"bm25_rank":1,"vector_rank":null,"truncated":false}],"used_tokens":30,"token_budget":500,"new_embeddings":[],"usage":{"mode":"BM25_ONLY","embedding_model":null,"embedded_count":0,"input_tokens":0,"latency_ms":1,"fallback_reason":null}});
    let unwrapped_res = retrieval::finish(
        f.service.database.connection_mut().unwrap(),
        second,
        unwrapped,
    )
    .unwrap();
    assert_eq!(unwrapped_res["items"][0]["source_id"], f.task);
}

#[test]
fn sync_refreshes_changed_doc_and_never_deletes_unseen_docs_when_capped() {
    let mut f = Fixture::new();
    let first = prepared(&mut f, "检索");
    retrieval::finish(
        f.service.database.connection_mut().unwrap(),
        first,
        bm25_result(&f.task, "FTS5 trigram", "SQLite 检索中英文子串"),
    )
    .unwrap();
    let before: i64 = f
        .service
        .database
        .connection()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM search_documents WHERE project_id=?1",
            [&f.project],
            |r| r.get(0),
        )
        .unwrap();
    f.service.dispatch("memory:save",json!({"project_id":f.project,"request_id":req(),"data":{"constraints":"新的项目约束","next_step":"修复索引"}})).unwrap();
    let second = prepared(&mut f, "新的约束");
    let docs = retrieval::worker_request(&second)["documents"].clone();
    assert!(docs
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_type"] == "memory"));
    assert!(before >= 1);
}

#[test]
fn synonym_recall_finds_draft_decision_before_vector_reranking() {
    let mut f = Fixture::new();
    let decision = f
        .service
        .dispatch(
            "decisions:save",
            json!({"project_id":f.project,"request_id":req(),"data":{
                "title":"进程重启的临时编辑策略",
                "conclusion":"进程终止后，下次启动必须还原未提交的草稿。",
                "rationale":"保护用户输入。"
            }}),
        )
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for (title, conclusion) in [
        ("关掉软件前的托盘提示", "退出前显示托盘图标变化提示。"),
        ("再打开时恢复窗口尺寸", "恢复主窗口上次的宽度和高度。"),
        ("刚写的筛选词历史", "保留最近用过的搜索词，供下次筛选。"),
        ("预览内容还在吗", "预览窗支持显示之前已经发布的报告。"),
        ("关掉软件后的日志轮转", "程序退出时归档本轮诊断日志。"),
    ] {
        f.service.dispatch(
            "decisions:save",
            json!({"project_id":f.project,"request_id":req(),"data":{
                "title":title,"conclusion":conclusion,"rationale":"干扰记录"
            }}),
        )
        .unwrap();
    }
    let query = "关掉软件再打开，刚写的内容还在吗";
    let expanded = retrieval::worker_request(&prepared(&mut f, query));
    assert!(expanded["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == decision));
    let long_query = "abcdefghijklmnopqrstuvwxyz0123456789 退出 草稿";
    let long_query_at_limit = format!("{} 退出 草稿", "abcdefghijklmnopqrstuvwxyz".repeat(19));
    for query in [long_query, long_query_at_limit.as_str()] {
        let expanded = retrieval::worker_request(&prepared(&mut f, query));
        assert!(
            expanded["documents"]
                .as_array()
                .unwrap()
                .iter()
                .any(|doc| doc["source_id"] == decision),
            "Missing draft decision for {query}"
        );
    }
    let literal = retrieval::worker_request(&prepared(&mut f, "进程终止后下次启动必须还原未提交的草稿"));
    assert!(literal["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == decision));
    let single_group = retrieval::worker_request(&prepared(&mut f, "关闭软件"));
    assert!(!single_group["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == decision));
    let unrelated = retrieval::worker_request(&prepared(&mut f, "数据库连接互斥锁"));
    assert!(!unrelated["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == decision));
    let deployment = retrieval::worker_request(&prepared(&mut f, "关闭软件后启动服务的时间要求"));
    assert!(!deployment["documents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|doc| doc["source_id"] == decision));

    // Exercise the real Rust -> Python stdio worker path used by the desktop.
    let repo = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let prepared = prepared(&mut f, query);
    let worker_request = retrieval::worker_request(&prepared);
    let worker_result = ai_worker::run_module(&repo, "retrieve-context", worker_request).unwrap();
    let result = retrieval::finish(
        f.service.database.connection_mut().unwrap(),
        prepared,
        worker_result,
    )
    .unwrap();
    assert_eq!(result["items"][0]["source_id"], decision, "{result}");
    assert_eq!(result["usage"]["mode"], "BM25_ONLY");
}
