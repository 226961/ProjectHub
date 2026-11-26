use project_hub_core::{common, database::Database, decisions, error, projects};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
struct Fixture {
    db: Database,
    _dir: tempfile::TempDir,
    p: String,
    t: String,
}
fn req() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn fields() -> Value {
    json!({"title":" 保持本地优先 ","conclusion":"继续使用 SQLite","rationale":"简单可维护"})
}
impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("artifacts/tmp/tauri/decisions");
        fs::create_dir_all(&root).unwrap();
        let dir = tempfile::tempdir_in(root).unwrap();
        let mut db = Database::open(&dir.path().join("app.sqlite")).unwrap();
        let p = projects::dispatch(
            db.connection_mut().unwrap(),
            "projects:save",
            json!({"request_id":req(),"data":{"name":"A"}}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let t = projects::dispatch(
            db.connection_mut().unwrap(),
            "projects:save-task",
            json!({"request_id":req(),"project_id":p,"data":{"title":"任务"}}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        Self {
            db,
            _dir: dir,
            p,
            t,
        }
    }
    fn call(&mut self, c: &str, i: Value) -> error::AppResult<Value> {
        decisions::dispatch(self.db.connection_mut().unwrap(), c, i)
    }
    fn create(&mut self) -> String {
        self.call(
            "decisions:save",
            json!({"request_id":req(),"project_id":self.p,"data":fields()}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn detail(&mut self, id: &str) -> Value {
        self.call(
            "decisions:detail",
            json!({"project_id":self.p,"decision_id":id}),
        )
        .unwrap()
    }
    fn count(&self, table: &str) -> i64 {
        self.db
            .connection()
            .unwrap()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
}
fn code(r: error::AppResult<Value>, c: &str) {
    assert_eq!(r.unwrap_err().code, c);
}
#[test]
fn immutable_b1_revisions_and_history_survive_restart() {
    let mut f = Fixture::new();
    let id = f.create();
    let original = f.detail(&id);
    assert_eq!(original["decision"]["title"], "保持本地优先");
    assert_eq!(original["decision"]["revision"], 1);
    let mut data = fields();
    data["conclusion"] = json!("更新结论");
    data["task_id"] = json!(f.t);
    let input =
        json!({"request_id":req(),"project_id":f.p,"id":id,"expected_revision":1,"data":data});
    f.call("decisions:save", input.clone()).unwrap();
    let d = f.detail(&id);
    assert_eq!(d["decision"]["revision"], 2);
    assert_eq!(
        d["decision"]["created_at"],
        original["decision"]["created_at"]
    );
    assert_eq!(d["revisions"].as_array().unwrap().len(), 2);
    assert_eq!(d["revisions"][1], original["revisions"][0]);
    assert_eq!(d["revisions"][0]["task_id"], f.t);
    assert_eq!(d["revisions"][0].as_object().unwrap().len(), 10);
    let mut stale = input.clone();
    stale["request_id"] = json!(req());
    code(f.call("decisions:save", stale), "CONFLICT");
    let file = f.db.file.clone();
    f.db.close().unwrap();
    f.db = Database::open(&file).unwrap();
    assert_eq!(f.detail(&id), d);
    f.call("decisions:save", input).unwrap();
    assert_eq!(f.count("decision_revisions"), 2);
    let row = common::one(
        f.db.connection().unwrap(),
        "SELECT * FROM activity_logs WHERE action='decision.updated'",
        [],
    )
    .unwrap()
    .unwrap();
    let before: Value = serde_json::from_str(row["before_json"].as_str().unwrap()).unwrap();
    let after: Value = serde_json::from_str(row["after_json"].as_str().unwrap()).unwrap();
    assert_eq!(before, original["decision"]);
    assert_eq!(after, d["decision"]);
}
#[test]
fn decision_creation_is_idempotent_and_does_not_change_task_or_focus() {
    let mut f = Fixture::new();
    let before = common::task(f.db.connection().unwrap(), &f.p, &f.t).unwrap();
    let input = json!({"request_id":req(),"project_id":f.p,"data":fields()});
    let result = f.call("decisions:save", input.clone()).unwrap();
    let mut normalized = input.clone();
    normalized["data"]["title"] = json!("保持本地优先");
    normalized["data"]["alternatives"] = json!("");
    normalized["data"]["task_id"] = Value::Null;
    normalized["expected_revision"] = Value::Null;
    assert_eq!(f.call("decisions:save", normalized).unwrap(), result);
    assert_eq!(f.count("decision_revisions"), 1);
    assert_eq!(
        common::task(f.db.connection().unwrap(), &f.p, &f.t).unwrap(),
        before
    );
    let mut changed = input;
    changed["data"]["title"] = json!("不同内容");
    code(f.call("decisions:save", changed), "CONFLICT");
    assert_eq!(f.count("decisions"), 1);
}
#[test]
fn strict_inputs_require_revision_pair_and_reject_unknown_nullable_and_utf16_errors() {
    let mut f = Fixture::new();
    let base = json!({"request_id":req(),"project_id":f.p,"data":fields()});
    for (key, value) in [
        ("title", json!(" ")),
        ("conclusion", json!("")),
        ("rationale", Value::Null),
        ("task_id", json!("bad")),
        ("alternatives", Value::Null),
        ("title", json!("🙂".repeat(76))),
        ("extra", json!(0)),
    ] {
        let mut input = base.clone();
        input["data"][key] = value;
        code(f.call("decisions:save", input), "INVALID_INPUT");
    }
    for (key, value) in [
        ("expected_revision", json!(1)),
        ("expected_revision", json!(9007199254740992_i64)),
        ("id", json!(req())),
        ("extra", json!(true)),
    ] {
        let mut input = base.clone();
        input[key] = value;
        code(f.call("decisions:save", input), "INVALID_INPUT");
    }
    code(
        f.call(
            "decisions:detail",
            json!({"project_id":f.p,"decision_id":req(),"extra":0}),
        ),
        "INVALID_INPUT",
    );
    code(
        f.call("decisions:list", json!({"project_id":f.p,"extra":0})),
        "INVALID_INPUT",
    );
    code(f.call("projects:save", base), "INVALID_INPUT");
    assert_eq!(f.count("decisions"), 0);
}
#[test]
fn decision_cross_project_and_missing_references_leave_no_rows() {
    let mut f = Fixture::new();
    let id = f.create();
    let other = projects::dispatch(
        f.db.connection_mut().unwrap(),
        "projects:save",
        json!({"request_id":req(),"data":{"name":"B"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    code(
        f.call(
            "decisions:detail",
            json!({"project_id":other,"decision_id":id}),
        ),
        "NOT_FOUND",
    );
    code(
        f.call("decisions:list", json!({"project_id":req()})),
        "NOT_FOUND",
    );
    let mut data = fields();
    data["task_id"] = json!(f.t);
    code(
        f.call(
            "decisions:save",
            json!({"request_id":req(),"project_id":other,"data":data}),
        ),
        "BUSINESS_RULE",
    );
    code(f.call("decisions:save",json!({"request_id":req(),"project_id":other,"id":id,"expected_revision":1,"data":fields()})),"NOT_FOUND");
    assert_eq!(f.count("decisions"), 1);
    assert_eq!(f.count("decision_revisions"), 1);
}
#[test]
fn history_failure_rolls_back_latest_snapshot_touch_receipt_and_allows_retry() {
    let mut f = Fixture::new();
    let id = f.create();
    let before = f.detail(&id);
    let project = common::project(f.db.connection().unwrap(), &f.p).unwrap();
    let receipts = f.count("mutation_requests");
    let input = json!({"request_id":req(),"project_id":f.p,"id":id,"expected_revision":1,"data":{"title":"新标题","conclusion":"结论","rationale":"理由"}});
    f.db.connection().unwrap().execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON activity_logs WHEN NEW.entity_type='decision' BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    code(f.call("decisions:save", input.clone()), "STORAGE_ERROR");
    assert_eq!(f.detail(&id), before);
    assert_eq!(
        common::project(f.db.connection().unwrap(), &f.p).unwrap(),
        project
    );
    assert_eq!(f.count("mutation_requests"), receipts);
    f.db.connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_history")
        .unwrap();
    f.call("decisions:save", input).unwrap();
    assert_eq!(f.count("decision_revisions"), 2);
}
#[test]
fn complete_revision_history_is_not_limited_by_recent_activity() {
    let mut f = Fixture::new();
    let id = f.create();
    for revision in 1..=105 {
        f.call("decisions:save",json!({"request_id":req(),"project_id":f.p,"id":id,"expected_revision":revision,"data":{"title":"演进记录","conclusion":format!("版本 {revision}"),"rationale":"保留历史"}})).unwrap();
    }
    let d = f.detail(&id);
    assert_eq!(d["revisions"].as_array().unwrap().len(), 106);
    assert_eq!(d["revisions"][0]["revision"], 106);
    assert_eq!(d["revisions"][105]["revision"], 1);
    let pd = projects::dispatch(
        f.db.connection_mut().unwrap(),
        "projects:detail",
        json!({"project_id":f.p}),
    )
    .unwrap();
    assert_eq!(pd["history"].as_array().unwrap().len(), 100);
    let recent =
        projects::dispatch(f.db.connection_mut().unwrap(), "data:recent", Value::Null).unwrap();
    assert_eq!(recent.as_array().unwrap().len(), 12);
}

#[test]
fn positional_arrays_are_not_decision_objects() {
    let mut f = Fixture::new();
    code(f.call("decisions:list", json!([f.p])), "INVALID_INPUT");
    code(f.call("decisions:save",json!({"request_id":req(),"project_id":f.p,"data":["title","conclusion","rationale",null,"",""]})),"INVALID_INPUT");
    assert_eq!(f.count("decisions"), 0);
}
