use project_hub_core::{
    common::{new_id, now},
    database::Database,
    lifecycle,
};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
struct Case {
    _dir: tempfile::TempDir,
    db: Database,
    p: String,
    t: String,
}
impl Case {
    fn new() -> Self {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("artifacts/tmp/tauri/unit");
        fs::create_dir_all(&base).unwrap();
        let dir = tempfile::tempdir_in(base).unwrap();
        let db = Database::open(&dir.path().join("app.sqlite")).unwrap();
        let p = new_id();
        let t = new_id();
        db.connection().unwrap().execute("INSERT INTO projects(id,name,created_at,updated_at) VALUES(?1,'生命周期项目',?2,?2)",rusqlite::params![p,now()]).unwrap();
        db.connection().unwrap().execute("INSERT INTO tasks(id,project_id,title,status,created_at,updated_at) VALUES(?1,?2,'任务','IN_PROGRESS',?3,?3)",rusqlite::params![t,p,now()]).unwrap();
        Self {
            _dir: dir,
            db,
            p,
            t,
        }
    }
    fn detail(&mut self) -> Value {
        lifecycle::dispatch(
            self.db.connection_mut().unwrap(),
            "flow:detail",
            json!({"project_id":self.p,"task_id":self.t}),
        )
        .unwrap()
    }
    fn input(&mut self, extra: Value) -> Value {
        let mut data = json!({"project_id":self.p,"task_id":self.t,"request_id":new_id(),"expected_revision":self.detail()["task"]["revision"]});
        data.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        data
    }
    fn record(&mut self, extra: Value) -> project_hub_core::error::AppResult<Value> {
        let input = self.input(extra);
        lifecycle::dispatch(self.db.connection_mut().unwrap(), "flow:record", input)
    }
    fn run(&mut self) -> String {
        self.record(json!({"execution":{"actor":"人工","outcome":"SUCCESS","summary":"已实现","state":"v1"}})).unwrap()["id"].as_str().unwrap().into()
    }
}
#[test]
fn record_returns_all_created_ids_and_saved_revision_and_receipt_is_scoped() {
    let mut c = Case::new();
    let input = c.input(json!({"execution":{"actor":"人工","outcome":"SUCCESS","summary":"已实现","state":"v1"},"verification":proof(true),"acceptance":{"passed":true,"notes":"用户确认"}}));
    let request_id = input["request_id"].as_str().unwrap().to_owned();
    let saved = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input.clone()).unwrap();
    assert_eq!(saved["id"], saved["execution_id"]);
    assert!(saved["execution_id"].as_str().is_some());
    assert!(saved["verification_id"].as_str().is_some());
    assert!(saved["acceptance_id"].as_str().is_some());
    assert_eq!(saved["task_revision"], c.detail()["task"]["revision"]);
    let receipt = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", json!({"project_id":c.p,"task_id":c.t,"request_id":request_id})).unwrap();
    assert_eq!(receipt, saved);
    let unknown = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", json!({"project_id":c.p,"task_id":c.t,"request_id":new_id()})).unwrap_err();
    assert_eq!(unknown.code, "NOT_FOUND");
    let foreign = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", json!({"project_id":new_id(),"task_id":c.t,"request_id":input["request_id"]})).unwrap_err();
    assert_eq!(foreign.code, "NOT_FOUND");
    let replay = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input).unwrap();
    assert_eq!(replay, saved);
    assert_eq!(c.detail()["executions"].as_array().unwrap().len(), 1);
    assert_eq!(c.detail()["verifications"].as_array().unwrap().len(), 1);
    assert_eq!(c.detail()["acceptances"].as_array().unwrap().len(), 1);
}
#[test]
fn legacy_receipt_query_and_replay_do_not_guess_missing_fields_or_write_again() {
    let mut c = Case::new();
    let input = c.input(json!({"execution":{"actor":"人工","outcome":"SUCCESS","summary":"已实现","state":"v1"},"verification":proof(true),"acceptance":{"passed":true,"notes":"已确认"}}));
    let saved = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input.clone()).unwrap();
    let legacy = json!({"id":saved["id"]});
    // 仅在隔离测试库模拟旧版已保存的回执；相关验证和验收仍然存在。
    c.db.connection().unwrap().execute(
        "UPDATE mutation_requests SET result=?1 WHERE request_id=?2",
        rusqlite::params![legacy.to_string(),input["request_id"].as_str().unwrap()],
    ).unwrap();
    let before = c.detail();
    let expected = json!({"id":saved["id"],"execution_id":saved["id"],"verification_id":null,"acceptance_id":null,"task_revision":null});
    let receipt = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", json!({"project_id":c.p,"task_id":c.t,"request_id":input["request_id"]})).unwrap();
    assert_eq!(receipt, expected);
    let replay = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input).unwrap();
    assert_eq!(replay, expected);
    assert_eq!(c.detail(), before);
}

#[test]
fn receipt_is_scoped_to_task_and_operation_and_rejects_invalid_keys() {
    let mut c = Case::new();
    let input = c.input(json!({"execution":{"actor":"人工","outcome":"FAILED","summary":"未完成","state":"v1"}}));
    let saved = lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input.clone()).unwrap();
    assert!(saved["verification_id"].is_null());
    assert!(saved["acceptance_id"].is_null());
    let key = json!({"project_id":c.p,"task_id":c.t,"request_id":input["request_id"]});
    let mut foreign = key.clone();
    foreign["task_id"] = json!(new_id());
    assert_eq!(lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", foreign).unwrap_err().code, "NOT_FOUND");
    let snapshot_input = c.input(json!({"body":"交接内容"}));
    lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:snapshot-save", snapshot_input.clone()).unwrap();
    let mut wrong_operation = key.clone();
    wrong_operation["request_id"] = snapshot_input["request_id"].clone();
    assert_eq!(lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", wrong_operation).unwrap_err().code, "NOT_FOUND");
    let mut invalid = key.clone();
    invalid["request_id"] = json!("invalid");
    assert_eq!(lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", invalid).unwrap_err().code, "INVALID_INPUT");
    let mut extra = key;
    extra["unexpected"] = json!(true);
    assert_eq!(lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record-receipt", extra).unwrap_err().code, "INVALID_INPUT");
}

fn proof(passed: bool) -> Value {
    json!({"method":"TEST","scope":"全部范围","state":"v1","passed":passed,"covers_scope":true,"notes":"实际验证"})
}
#[test]
fn saved_references_are_exact_read_only_and_scoped_to_the_execution() {
    let mut c = Case::new();
    let execution = c.run();
    c.record(json!({"execution_id":execution,"verification":proof(true)})).unwrap();
    let verification = c.detail()["verifications"][0]["id"].clone();
    // Legacy free text, including whitespace, is copied from storage without normalization.
    let original = "  C:\\中文证据\\报告.txt\r\nhttps://example.test/a\n<script>text</script>\n  ";
    c.db.connection().unwrap().execute("UPDATE verifications SET \"references\"=?1 WHERE id=?2", rusqlite::params![original,verification.as_str().unwrap()]).unwrap();
    let input = json!({"project_id":c.p,"task_id":c.t,"execution_id":execution,"verification_id":verification});
    let before = c.detail();
    assert_eq!(lifecycle::saved_references(c.db.connection().unwrap(),input.clone()).unwrap(),original);
    assert_eq!(c.detail(),before);
    for field in ["project_id","task_id","execution_id","verification_id"] {
        let mut wrong = input.clone();wrong[field]=json!(new_id());
        assert!(lifecycle::saved_references(c.db.connection().unwrap(),wrong).is_err(),"{field}");
    }
    let mut injected = input.clone();injected["text"]=json!("arbitrary clipboard input");
    assert!(lifecycle::saved_references(c.db.connection().unwrap(),injected).is_err());
    c.record(json!({"execution_id":execution,"acceptance":{"passed":false,"notes":"测试旧轮次引用可读"}})).unwrap();
    let other_execution = c.run();
    c.record(json!({"execution_id":other_execution,"verification":proof(true)})).unwrap();
    let other_verification=c.detail()["verifications"][0]["id"].clone();
    let mut cross=input.clone();cross["verification_id"]=other_verification;
    assert!(lifecycle::saved_references(c.db.connection().unwrap(),cross).is_err());
    // Previous executions and archived projects remain readable.
    c.db.connection().unwrap().execute("UPDATE tasks SET work_epoch=work_epoch+1 WHERE id=?1",[&c.t]).unwrap();
    c.db.connection().unwrap().execute("UPDATE projects SET status='ARCHIVED' WHERE id=?1",[&c.p]).unwrap();
    assert_eq!(lifecycle::saved_references(c.db.connection().unwrap(),input.clone()).unwrap(),original);
    c.db.connection().unwrap().execute("UPDATE verifications SET \"references\"='' WHERE id=?1",[verification.as_str().unwrap()]).unwrap();
    assert_eq!(lifecycle::saved_references(c.db.connection().unwrap(),input).unwrap_err().code,"BUSINESS_RULE");
}
#[test]
fn snapshots_are_immutable_and_retry_returns_same_id() {
    let mut c = Case::new();
    let body = lifecycle::dispatch(
        c.db.connection_mut().unwrap(),
        "flow:draft",
        json!({"project_id":c.p,"task_id":c.t}),
    )
    .unwrap();
    assert!(body.as_str().unwrap().contains("## 下一步建议"));
    let input = c.input(json!({"body":body}));
    let first = lifecycle::dispatch(
        c.db.connection_mut().unwrap(),
        "flow:snapshot-save",
        input.clone(),
    )
    .unwrap();
    assert_eq!(
        lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:snapshot-save", input).unwrap(),
        first
    );
    let second = c.input(json!({"body":"下一份快照"}));
    lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:snapshot-save", second).unwrap();
    assert_eq!(c.detail()["snapshots"].as_array().unwrap().len(), 2);
    let old = lifecycle::snapshot(
        c.db.connection().unwrap(),
        json!({"project_id":c.p,"task_id":c.t,"snapshot_id":first["id"]}),
    )
    .unwrap();
    assert_eq!(old["body"], body);
}
#[test]
fn combined_record_is_atomic_idempotent_and_preserves_numeric_and_json_types() {
    let mut c = Case::new();
    let input=c.input(json!({"execution":{"actor":"人工","outcome":"SUCCESS","summary":"实现","state":"v1"},"verification":proof(true),"acceptance":{"passed":true,"notes":"用户验收"}}));
    let first =
        lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input.clone()).unwrap();
    assert_eq!(
        lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", input).unwrap(),
        first
    );
    let data = c.detail();
    assert_eq!(data["task"]["status"], "ACCEPTED");
    assert_eq!(data["executions"].as_array().unwrap().len(), 1);
    assert_eq!(data["verifications"][0]["passed"], 1);
    assert!(data["acceptances"][0]["verification_ids"].is_string());
}
#[test]
fn unresolved_failure_blocks_acceptance_until_explicit_recheck() {
    let mut c = Case::new();
    let id = c.run();
    assert!(c
        .record(json!({"execution_id":id,"acceptance":{"passed":true,"notes":"不能跳过验证"}}))
        .is_err());
    c.record(json!({"execution_id":id,"verification":proof(false)}))
        .unwrap();
    let failed = c.detail()["verifications"][0]["id"].clone();
    c.record(json!({"execution_id":id,"verification":proof(true)}))
        .unwrap();
    assert_eq!(c.detail()["task"]["status"], "IMPLEMENTED");
    assert!(c
        .record(json!({"execution_id":id,"acceptance":{"passed":true,"notes":"还有失败"}}))
        .is_err());
    let mut check = proof(true);
    check["resolves"] = json!([failed]);
    c.record(json!({"execution_id":id,"verification":check}))
        .unwrap();
    assert_eq!(c.detail()["task"]["status"], "VERIFIED");
    c.record(json!({"execution_id":id,"acceptance":{"passed":true,"notes":"用户验收"}}))
        .unwrap();
    assert_eq!(c.detail()["task"]["status"], "ACCEPTED");
}
#[test]
fn rejection_advances_epoch_and_old_evidence_cannot_be_reused() {
    let mut c = Case::new();
    let id = c.run();
    c.record(json!({"execution_id":id,"verification":proof(true)}))
        .unwrap();
    let epoch = c.detail()["task"]["work_epoch"].as_i64().unwrap();
    c.record(json!({"execution_id":id,"acceptance":{"passed":false,"notes":"重新开发"}}))
        .unwrap();
    let data = c.detail();
    assert_eq!(data["task"]["status"], "IN_PROGRESS");
    assert_eq!(data["task"]["work_epoch"], epoch + 1);
    assert!(data["task"]["current_execution_id"].is_null());
    assert!(c
        .record(json!({"execution_id":id,"verification":proof(true)}))
        .is_err());
}
#[test]
fn history_failure_rolls_back_all_new_evidence() {
    let mut c = Case::new();
    let before = c.detail();
    c.db.connection().unwrap().execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON activity_logs BEGIN SELECT RAISE(ABORT,'history failure'); END;").unwrap();
    assert!(c.record(json!({"execution":{"actor":"人工","outcome":"SUCCESS","summary":"实现","state":"v1"},"verification":proof(true),"acceptance":{"passed":true,"notes":"确认"}})).is_err());
    assert_eq!(c.detail(), before);
    let count: i64 =
        c.db.connection()
            .unwrap()
            .query_row("SELECT count(*) FROM mutation_requests", [], |r| r.get(0))
            .unwrap();
    assert_eq!(count, 0);
}
#[test]
fn partial_or_wrong_state_verification_cannot_accept_and_cross_task_is_rejected() {
    let mut c = Case::new();
    let id = c.run();
    let mut wrong = proof(true);
    wrong["state"] = json!("different");
    assert!(c
        .record(json!({"execution_id":id,"verification":wrong}))
        .is_err());
    let mut partial = proof(true);
    partial["covers_scope"] = json!(false);
    c.record(json!({"execution_id":id,"verification":partial}))
        .unwrap();
    assert!(c
        .record(json!({"execution_id":id,"acceptance":{"passed":true,"notes":"不够"}}))
        .is_err());
    let other = new_id();
    c.db.connection().unwrap().execute("INSERT INTO tasks(id,project_id,title,created_at,updated_at) VALUES(?1,?2,'别的任务',?3,?3)",rusqlite::params![other,c.p,now()]).unwrap();
    c.t = other;
    assert!(c
        .record(json!({"execution_id":id,"acceptance":{"passed":true,"notes":"越权"}}))
        .is_err());
}

#[test]
fn positional_arrays_and_non_object_nested_payloads_are_rejected_like_zod() {
    let mut c = Case::new();
    for bad in [
        json!([c.p, c.t]),
        json!({"project_id":c.p,"task_id":c.t,"extra":true}),
    ] {
        assert_eq!(
            lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:detail", bad)
                .unwrap_err()
                .code,
            "INVALID_INPUT"
        );
    }
    let bad = c.input(json!({"execution":["人工","SUCCESS","实现","v1",null]}));
    assert_eq!(
        lifecycle::dispatch(c.db.connection_mut().unwrap(), "flow:record", bad)
            .unwrap_err()
            .code,
        "INVALID_INPUT"
    );
}
