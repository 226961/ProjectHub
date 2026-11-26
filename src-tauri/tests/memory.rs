use project_hub_core::{common as c, database::MIGRATIONS, error::AppResult, memory, projects};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn req() -> String {
    c::new_id()
}
struct Fixture {
    conn: Connection,
    p: String,
    t: String,
}
impl Fixture {
    fn new() -> Self {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        for sql in MIGRATIONS {
            conn.execute_batch(sql).unwrap();
        }
        let p = projects::dispatch(
            &mut conn,
            "projects:save",
            json!({"request_id":req(),"data":{"name":"记忆项目","goal":"恢复项目主线"}}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let t = projects::dispatch(
            &mut conn,
            "projects:save-task",
            json!({"request_id":req(),"project_id":p,"data":{"title":"当前任务"}}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        Self { conn, p, t }
    }
    fn call(&mut self, channel: &str, input: Value) -> AppResult<Value> {
        memory::dispatch(&mut self.conn, channel, input)
    }
    fn detail(&mut self) -> Value {
        self.call("memory:detail", json!({"project_id":self.p}))
            .unwrap()
    }
    fn project(&self) -> Value {
        c::project(&self.conn, &self.p).unwrap()
    }
    fn count(&self, table: &str) -> i64 {
        self.conn
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
    fn snapshot(&self, task: &str) -> String {
        let id = req();
        self.conn
            .execute(
                "INSERT INTO handoff_snapshots VALUES(?1,?2,?3,'A-v1','交接原文',?4)",
                params![id, self.p, task, c::now()],
            )
            .unwrap();
        id
    }
}
fn code(result: AppResult<Value>, expected: &str) {
    let error = result.unwrap_err();
    assert_eq!(error.code, expected, "{error}");
    assert!(error
        .message
        .chars()
        .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
}

#[test]
fn memory_revisions_are_immutable_and_retries_do_not_touch_twice() {
    let mut f = Fixture::new();
    let before = f.project();
    assert_eq!(
        f.detail(),
        json!({"memory":null,"issues":[],"revisions":[]})
    );
    let input = json!({"request_id":req(),"project_id":f.p,"data":{"constraints":" 仅本地 ","next_step":" 用户安排 "}});
    let saved = f.call("memory:save", input.clone()).unwrap();
    assert_eq!(saved, json!({"id":f.p}));
    let original = f.detail();
    assert_eq!(original["memory"]["constraints"], "仅本地");
    assert_eq!(original["memory"]["key_directories"], "");
    assert_eq!(original["memory"]["revision"], 1);
    assert_eq!(original["memory"].as_object().unwrap().len(), 9);
    assert_eq!(original["revisions"][0], original["memory"]);
    assert_eq!(
        f.project()["revision"].as_i64().unwrap(),
        before["revision"].as_i64().unwrap() + 1
    );
    let mut normalized = input;
    normalized["expected_revision"] = Value::Null;
    normalized["data"] = json!({"constraints":"仅本地","key_directories":"","run_entry":"","data_location":"","next_step":"用户安排"});
    let project = f.project();
    assert_eq!(f.call("memory:save", normalized.clone()).unwrap(), saved);
    assert_eq!(project, f.project());
    normalized["data"]["next_step"] = json!("另一操作");
    code(f.call("memory:save", normalized), "CONFLICT");
    let update = json!({"request_id":req(),"project_id":f.p,"expected_revision":1,"data":{"run_entry":"npm run dev"}});
    f.call("memory:save", update.clone()).unwrap();
    let latest = f.detail();
    assert_eq!(latest["memory"]["revision"], 2);
    assert_eq!(
        latest["memory"]["created_at"],
        original["memory"]["created_at"]
    );
    assert_eq!(latest["revisions"][1], original["revisions"][0]);
    let mut stale = update;
    stale["request_id"] = json!(req());
    code(f.call("memory:save", stale), "CONFLICT");
    code(
        f.call(
            "memory:save",
            json!({"request_id":req(),"project_id":f.p,"data":{}}),
        ),
        "CONFLICT",
    );
    assert_eq!(f.count("project_memory_revisions"), 2);
    let log = c::one(
        &f.conn,
        "SELECT * FROM activity_logs WHERE entity_type='memory' AND action='memory.updated'",
        [],
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(log["before_json"].as_str().unwrap()).unwrap(),
        original["memory"]
    );
    assert_eq!(
        serde_json::from_str::<Value>(log["after_json"].as_str().unwrap()).unwrap(),
        latest["memory"]
    );
    assert_eq!(f.project()["goal"], before["goal"]);
}

#[test]
fn issues_only_resolve_manually_and_audit_keeps_previous_content() {
    let mut f = Fixture::new();
    let input = json!({"request_id":req(),"project_id":f.p,"data":{"title":" 待确认数据位置 ","details":"需用户核对"}});
    let result = f.call("memory:issue-save", input.clone()).unwrap();
    assert_eq!(f.call("memory:issue-save", input).unwrap(), result);
    let initial = f.detail()["issues"][0].clone();
    assert_eq!(initial["resolved"], 0);
    f.call(
        "memory:save",
        json!({"request_id":req(),"project_id":f.p,"data":{"data_location":"D:/data"}}),
    )
    .unwrap();
    assert_eq!(f.detail()["issues"][0]["resolved"], 0);
    let edit = json!({"request_id":req(),"project_id":f.p,"id":result["id"],"expected_revision":1,"data":{"title":"位置已核对","details":"用户确认本地目录","resolved":true}});
    f.call("memory:issue-save", edit.clone()).unwrap();
    let after = f.detail()["issues"][0].clone();
    assert_eq!(after["resolved"], 1);
    assert_eq!(after["revision"], 2);
    let mut stale = edit;
    stale["request_id"] = json!(req());
    code(f.call("memory:issue-save", stale), "CONFLICT");
    let log = c::one(
        &f.conn,
        "SELECT * FROM activity_logs WHERE entity_type='issue' AND action='issue.updated'",
        [],
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(log["before_json"].as_str().unwrap()).unwrap(),
        initial
    );
    assert_eq!(
        serde_json::from_str::<Value>(log["after_json"].as_str().unwrap()).unwrap(),
        after
    );
}

#[test]
fn sessions_keep_raw_reference_and_support_literal_search_and_revision() {
    let mut f = Fixture::new();
    let snapshot = f.snapshot(&f.t);
    let reference = "  file:///D:/聊天记录\r\n复制 $(原文)\t  ";
    let input = json!({"request_id":req(),"project_id":f.p,"data":{"title":" 100%_恢复 ","agent":" Codex ","summary":"手工摘要","reference":reference,"task_id":f.t,"snapshot_id":snapshot}});
    let result = f.call("memory:session-save", input.clone()).unwrap();
    assert_eq!(f.call("memory:session-save", input).unwrap(), result);
    let list = f
        .call("memory:sessions", json!({"project_id":f.p,"keyword":"%_"}))
        .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["reference"], reference);
    assert_eq!(list[0]["agent"], "Codex");
    assert_eq!(
        memory::session_reference(&f.conn, json!({"project_id":f.p,"session_id":result["id"]}))
            .unwrap(),
        reference
    );
    assert!(f
        .call(
            "memory:sessions",
            json!({"project_id":f.p,"keyword":"不存在"})
        )
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    let update = json!({"request_id":req(),"project_id":f.p,"id":result["id"],"expected_revision":1,"data":{"title":"编辑摘要","summary":"新摘要"}});
    f.call("memory:session-save", update.clone()).unwrap();
    let latest = f
        .call("memory:sessions", json!({"project_id":f.p}))
        .unwrap();
    assert_eq!(latest[0]["revision"], 2);
    assert_eq!(latest[0]["created_at"], list[0]["created_at"]);
    let mut stale = update;
    stale["request_id"] = json!(req());
    code(f.call("memory:session-save", stale), "CONFLICT");
    assert_eq!(
        memory::session_reference(&f.conn, json!({"project_id":f.p,"session_id":result["id"]}))
            .unwrap_err()
            .code,
        "BUSINESS_RULE"
    );
}

#[test]
fn sessions_reject_foreign_task_snapshot_and_mismatched_task_atomically() {
    let mut f = Fixture::new();
    let snapshot = f.snapshot(&f.t);
    let other = projects::dispatch(
        &mut f.conn,
        "projects:save",
        json!({"request_id":req(),"data":{"name":"其他项目"}}),
    )
    .unwrap()["id"]
        .clone();
    let other_task = projects::dispatch(
        &mut f.conn,
        "projects:save-task",
        json!({"request_id":req(),"project_id":f.p,"data":{"title":"另一任务"}}),
    )
    .unwrap()["id"]
        .clone();
    let foreign_task = projects::dispatch(
        &mut f.conn,
        "projects:save-task",
        json!({"request_id":req(),"project_id":other,"data":{"title":"外项目任务"}}),
    )
    .unwrap()["id"]
        .clone();
    let receipts = f.count("mutation_requests");
    let before = f.project();
    for (project, task, snap) in [
        (other.clone(), json!(f.t), Value::Null),
        (other.clone(), Value::Null, json!(snapshot)),
        (json!(f.p), foreign_task, Value::Null),
        (json!(f.p), other_task, json!(snapshot)),
        (json!(f.p), Value::Null, json!(req())),
    ] {
        code(f.call("memory:session-save",json!({"request_id":req(),"project_id":project,"data":{"title":"关联测试","task_id":task,"snapshot_id":snap}})),"BUSINESS_RULE");
    }
    // A snapshot alone is allowed, but when both keys are present they must identify one task.
    let standalone=f.call("memory:session-save",json!({"request_id":req(),"project_id":f.p,"data":{"title":"仅交接快照","snapshot_id":snapshot}})).unwrap();
    assert_eq!(f.count("session_indexes"), 1);
    assert_eq!(f.count("mutation_requests"), receipts + 1);
    assert_eq!(
        f.project()["revision"].as_i64().unwrap(),
        before["revision"].as_i64().unwrap() + 1
    );
    assert_eq!(
        memory::session_reference(
            &f.conn,
            json!({"project_id":other,"session_id":standalone["id"]})
        )
        .unwrap_err()
        .code,
        "NOT_FOUND"
    );
}

#[test]
fn strict_inputs_match_shared_contract_and_read_operations_never_touch() {
    let mut f = Fixture::new();
    let before = f.project();
    for input in [
        Value::Null,
        json!([]),
        json!({"project_id":f.p,"extra":0}),
        json!({"project_id":"bad"}),
    ] {
        code(f.call("memory:detail", input), "INVALID_INPUT");
    }
    for data in [
        json!([]),
        Value::Null,
        json!({"constraints":null}),
        json!({"goal":"不允许复制权威目标"}),
        json!({"run_entry":"🙂".repeat(5001)}),
    ] {
        code(
            f.call(
                "memory:save",
                json!({"request_id":req(),"project_id":f.p,"data":data}),
            ),
            "INVALID_INPUT",
        );
    }
    for data in [
        json!({"title":" "}),
        json!({"title":"🙂".repeat(76)}),
        json!({"title":"问题","resolved":1}),
        json!({"title":"问题","details":null}),
    ] {
        code(
            f.call(
                "memory:issue-save",
                json!({"request_id":req(),"project_id":f.p,"data":data}),
            ),
            "INVALID_INPUT",
        );
    }
    for data in [
        json!({"title":"会话","reference":null}),
        json!({"title":"会话","reference":"🙂".repeat(5001)}),
        json!({"title":"会话","task_id":"bad"}),
        json!({"title":"会话","extra":true}),
    ] {
        code(
            f.call(
                "memory:session-save",
                json!({"request_id":req(),"project_id":f.p,"data":data}),
            ),
            "INVALID_INPUT",
        );
    }
    for (id, rev) in [
        (json!(req()), Value::Null),
        (Value::Null, json!(1)),
        (Value::Null, json!(9007199254740992_i64)),
        (Value::Null, json!(1.5)),
    ] {
        code(f.call("memory:issue-save",json!({"request_id":req(),"project_id":f.p,"id":id,"expected_revision":rev,"data":{"title":"问题"}})),"INVALID_INPUT");
    }
    code(
        f.call("memory:sessions", json!({"project_id":f.p,"keyword":null})),
        "INVALID_INPUT",
    );
    code(
        f.call("memory:detail", json!({"project_id":req()})),
        "NOT_FOUND",
    );
    f.detail();
    f.call("memory:sessions", json!({"project_id":f.p}))
        .unwrap();
    assert_eq!(f.project(), before);
    assert_eq!(f.count("project_memories"), 0);
}

#[test]
fn audit_failure_rolls_back_memory_issue_session_and_receipts() {
    let mut f = Fixture::new();
    let before = f.project();
    let receipts = f.count("mutation_requests");
    f.conn.execute_batch("CREATE TRIGGER fail_memory_history BEFORE INSERT ON activity_logs WHEN NEW.entity_type IN ('memory','issue','session') BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    let inputs = [
        ("memory:save", json!({})),
        ("memory:issue-save", json!({"title":"问题"})),
        ("memory:session-save", json!({"title":"会话"})),
    ];
    for (channel, data) in inputs {
        let input = json!({"request_id":req(),"project_id":f.p,"data":data});
        code(f.call(channel, input), "STORAGE_ERROR");
    }
    for table in [
        "project_memories",
        "project_memory_revisions",
        "memory_issues",
        "session_indexes",
    ] {
        assert_eq!(f.count(table), 0);
    }
    assert_eq!(f.project(), before);
    assert_eq!(f.count("mutation_requests"), receipts);
}

#[test]
fn migration_preserves_old_history_rowids_and_foreign_keys() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    for sql in MIGRATIONS.iter().take(5) {
        conn.execute_batch(sql).unwrap();
    }
    let p = projects::dispatch(
        &mut conn,
        "projects:save",
        json!({"request_id":req(),"data":{"name":"旧项目"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    conn.execute("UPDATE activity_logs SET rowid=41", [])
        .unwrap();
    let before = c::all(
        &conn,
        "SELECT rowid,* FROM activity_logs ORDER BY rowid",
        [],
    )
    .unwrap();
    conn.execute_batch(include_str!("../migrations/006.sql"))
        .unwrap();
    assert_eq!(
        c::all(
            &conn,
            "SELECT rowid,* FROM activity_logs ORDER BY rowid",
            []
        )
        .unwrap(),
        before
    );
    assert!(c::all(&conn, "PRAGMA foreign_key_check", [])
        .unwrap()
        .is_empty());
    let mut f = Fixture {
        conn,
        p,
        t: String::new(),
    };
    f.call(
        "memory:save",
        json!({"request_id":req(),"project_id":f.p,"data":{}}),
    )
    .unwrap();
    assert_eq!(f.count("project_memories"), 1);
    assert_eq!(
        c::all(
            &f.conn,
            "SELECT rowid,* FROM activity_logs WHERE rowid=41",
            []
        )
        .unwrap(),
        before
    );
}

#[test]
fn saved_memory_issue_and_session_survive_file_restart() {
    let root =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../artifacts/tmp/tauri/memory");
    std::fs::create_dir_all(&root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let path = dir.path().join("memory.sqlite");
    let mut f = Fixture::new();
    f.call(
        "memory:save",
        json!({"request_id":req(),"project_id":f.p,"data":{"constraints":"持久化"}}),
    )
    .unwrap();
    f.call(
        "memory:issue-save",
        json!({"request_id":req(),"project_id":f.p,"data":{"title":"遗留问题"}}),
    )
    .unwrap();
    f.call("memory:session-save",json!({"request_id":req(),"project_id":f.p,"data":{"title":"恢复会话","reference":" 原引用 "}})).unwrap();
    let detail = f.detail();
    let sessions = f
        .call("memory:sessions", json!({"project_id":f.p}))
        .unwrap();
    let mut dest = Connection::open(&path).unwrap();
    rusqlite::backup::Backup::new(&f.conn, &mut dest)
        .unwrap()
        .run_to_completion(100, std::time::Duration::from_millis(1), None)
        .unwrap();
    drop(dest);
    f.conn = Connection::open(&path).unwrap();
    f.conn.pragma_update(None, "foreign_keys", true).unwrap();
    assert_eq!(f.detail(), detail);
    assert_eq!(
        f.call("memory:sessions", json!({"project_id":f.p}))
            .unwrap(),
        sessions
    );
}
