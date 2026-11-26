use project_hub_core::{
    common::{new_id, now},
    database::Database,
    history, projects,
};
use rusqlite::params;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
struct Case {
    db: Database,
    _dir: tempfile::TempDir,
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
        let db = Database::open(&dir.path().join("history.sqlite")).unwrap();
        let p = new_id();
        let t = new_id();
        db.connection().unwrap().execute("INSERT INTO projects(id,name,status,created_at,updated_at) VALUES(?1,'归档项目','ARCHIVED',?2,?2)",params![p,now()]).unwrap();
        db.connection().unwrap().execute("INSERT INTO tasks(id,project_id,title,status,created_at,updated_at) VALUES(?1,?2,'中文任务 100%_\\路径','IN_PROGRESS',?3,?3)",params![t,p,now()]).unwrap();
        Self {
            db,
            _dir: dir,
            p,
            t,
        }
    }
    fn run(&self, outcome: &str, at: &str, summary: &str) -> String {
        let id = new_id();
        self.db.connection().unwrap().execute("INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,created_at) VALUES(?1,?2,?3,1,'人工',?4,?5,'v1',?6)",params![id,self.p,self.t,outcome,summary,at]).unwrap();
        id
    }
    fn proof(&self, e: &str, passed: bool, covers: bool) -> String {
        let id = new_id();
        self.db.connection().unwrap().execute("INSERT INTO verifications(id,execution_id,method,scope,command,state,passed,covers_scope,notes,created_at) VALUES(?1,?2,'TEST','全部范围','','v1',?3,?4,'实际检查',?5)",params![id,e,i64::from(passed),i64::from(covers),now()]).unwrap();
        id
    }
    fn current(&self, e: &str, status: &str) {
        self.db
            .connection()
            .unwrap()
            .execute(
                "UPDATE tasks SET status=?1,current_execution_id=?2 WHERE id=?3",
                params![status, e, self.t],
            )
            .unwrap();
    }
    fn query(&self, channel: &str, q: Value) -> Value {
        history::dispatch(self.db.connection().unwrap(), channel, q).unwrap()
    }
    fn pending(&self) -> Value {
        self.query("history:pending-acceptance", json!({}))
    }
    fn total(&self) -> i64 {
        self.pending()["total"].as_i64().unwrap()
    }
    fn accepted(&self, e: &str, passed: bool) {
        self.db
            .connection()
            .unwrap()
            .execute(
                "INSERT INTO acceptances VALUES(?1,?2,?3,'人工结论','[]',?4)",
                params![new_id(), e, i64::from(passed), now()],
            )
            .unwrap();
    }
}
#[test]
fn stable_pagination_keeps_all_outcomes_and_old_rounds_in_archived_projects() {
    let c = Case::new();
    let mut ids = Vec::new();
    for i in 0..121 {
        ids.push(c.run(
            if i % 3 == 0 {
                "SUCCESS"
            } else if i % 3 == 1 {
                "FAILED"
            } else {
                "INTERRUPTED"
            },
            "2026-11-11T00:00:00.000Z",
            &format!("摘要 {i}"),
        ));
    }
    c.db.connection()
        .unwrap()
        .execute("UPDATE tasks SET work_epoch=2 WHERE id=?1", [&c.t])
        .unwrap();
    let mut seen = Vec::new();
    for page in 1..=3 {
        let r = c.query("history:executions", json!({"page":page}));
        assert_eq!(r["total"], 121);
        assert_eq!(r["page_size"], 50);
        for e in r["items"].as_array().unwrap() {
            assert_eq!(e["project_name"], "归档项目");
            assert_eq!(e["task_status"], "IN_PROGRESS");
            seen.push(e["id"].as_str().unwrap().to_owned());
        }
    }
    ids.reverse();
    assert_eq!(seen, ids);
    assert_eq!(
        c.query("history:executions", json!({"page_size":100}))["items"]
            .as_array()
            .unwrap()
            .len(),
        100
    );
    assert_eq!(
        c.query("history:executions", json!({"page":4}))["items"],
        json!([])
    );
}
#[test]
fn filters_are_combined_literal_and_half_open_with_normalized_timezone() {
    let c = Case::new();
    c.run("FAILED", "2026-11-10T16:00:00.000Z", "中文结果 100%_\\路径");
    c.run("FAILED", "2026-11-11T16:00:00.000Z", "另一结果");
    c.run("SUCCESS", "2026-11-11T08:00:00.000Z", "成功摘要");
    let q = json!({"project_id":c.p,"task_id":c.t,"keyword":"100%_\\路径","outcome":"FAILED","from_time":"2026-11-11T00:00:00+08:00","to_time":"2026-11-12T00:00:00+08:00"});
    assert_eq!(c.query("history:executions", q)["total"], 1);
    assert_eq!(
        c.query("history:executions", json!({"keyword":"成功摘要"}))["total"],
        1
    );
    assert_eq!(
        c.query("history:executions", json!({"keyword":"中文任务"}))["total"],
        3
    );
    assert_eq!(
        c.query("history:executions", json!({"keyword":"不存在"}))["total"],
        0
    );
    assert_eq!(
        c.query("history:executions", json!({"keyword":"' OR 1=1 --"}))["total"],
        0
    );
}
#[test]
fn rejects_invalid_query_and_foreign_task_and_does_not_mutate_data() {
    let c = Case::new();
    c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "实现");
    let before = projects::dispatch(
        Database::open(&c._dir.path().join("history.sqlite"))
            .unwrap()
            .connection_mut()
            .unwrap(),
        "projects:detail",
        json!({"project_id":c.p}),
    )
    .unwrap();
    for q in [
        json!({"page":0}),
        json!({"page":1.5}),
        json!({"page":true}),
        json!({"page_size":101}),
        json!({"page_size":null}),
        json!({"outcome":"OTHER"}),
        json!({"from_time":"yesterday"}),
        json!({"from_time":"2026-11-12T00:00:00Z","to_time":"2026-11-11T00:00:00Z"}),
        json!({"sql":"DROP TABLE tasks"}),
        json!([]),
    ] {
        assert_eq!(
            history::dispatch(c.db.connection().unwrap(), "history:executions", q)
                .unwrap_err()
                .code,
            "INVALID_INPUT"
        );
    }
    assert!(history::dispatch(
        c.db.connection().unwrap(),
        "history:executions",
        json!({"project_id":c.p,"task_id":new_id()})
    )
    .is_err());
    assert!(history::dispatch(
        c.db.connection().unwrap(),
        "history:pending-acceptance",
        json!({"outcome":"FAILED"})
    )
    .is_err());
    c.pending();
    c.query("history:executions", json!({}));
    let after = projects::dispatch(
        Database::open(&c._dir.path().join("history.sqlite"))
            .unwrap()
            .connection_mut()
            .unwrap(),
        "projects:detail",
        json!({"project_id":c.p}),
    )
    .unwrap();
    assert_eq!(before, after);
}
#[test]
fn pending_requires_current_success_verified_full_coverage_and_no_unresolved_failure() {
    let c = Case::new();
    let e = c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "实现");
    c.current(&e, "IMPLEMENTED");
    assert_eq!(c.total(), 0);
    c.current(&e, "VERIFIED");
    assert_eq!(c.total(), 0);
    c.proof(&e, true, false);
    assert_eq!(c.total(), 0);
    let full = c.proof(&e, true, true);
    assert_eq!(c.total(), 1);
    let failed = c.proof(&e, false, false);
    assert_eq!(c.total(), 0);
    c.db.connection()
        .unwrap()
        .execute(
            "INSERT INTO verification_resolutions VALUES(?1,?2)",
            params![failed, full],
        )
        .unwrap();
    assert_eq!(c.total(), 1);
    c.proof(&e, true, true);
    assert_eq!(c.total(), 1); // EXISTS must not duplicate a task.
    let mut db = Database::open(&c._dir.path().join("history.sqlite")).unwrap();
    let summaries =
        projects::dispatch(db.connection_mut().unwrap(), "projects:list", Value::Null).unwrap();
    assert_eq!(summaries[0]["pending_acceptance_count"], c.total());
    c.db.connection()
        .unwrap()
        .execute("UPDATE tasks SET work_epoch=2 WHERE id=?1", [&c.t])
        .unwrap();
    assert_eq!(c.total(), 0);
}
#[test]
fn pending_does_not_use_failed_interrupted_noncurrent_or_other_task_executions() {
    let c = Case::new();
    for outcome in ["FAILED", "INTERRUPTED"] {
        let e = c.run(outcome, "2026-11-11T00:00:00.000Z", "未成功");
        c.current(&e, "VERIFIED");
        c.proof(&e, true, true);
        assert_eq!(c.total(), 0);
    }
    let old = c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "旧成功");
    c.proof(&old, true, true);
    let current = c.run("SUCCESS", "2026-11-11T01:00:00.000Z", "新执行");
    c.current(&current, "VERIFIED");
    assert_eq!(c.total(), 0);
    let other = new_id();
    c.db.connection().unwrap().execute("INSERT INTO tasks(id,project_id,title,status,current_execution_id,created_at,updated_at) VALUES(?1,?2,'外来引用','VERIFIED',?3,?4,?4)",params![other,c.p,old,now()]).unwrap();
    assert_eq!(c.total(), 0);
}
#[test]
fn acceptance_rejection_and_old_acceptance_do_not_create_false_pending_items() {
    let c = Case::new();
    let old = c.run("SUCCESS", "2026-11-10T00:00:00.000Z", "旧版本");
    c.proof(&old, true, true);
    c.current(&old, "VERIFIED");
    c.accepted(&old, true);
    assert_eq!(c.total(), 0);
    let e = c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "新版本");
    c.proof(&e, true, true);
    c.current(&e, "VERIFIED");
    assert_eq!(c.total(), 1);
    assert_eq!(
        c.query(
            "history:pending-acceptance",
            json!({"to_time":"2026-11-11T00:00:00Z"})
        )["total"],
        0
    );
    c.accepted(&e, false);
    c.current(&e, "IN_PROGRESS");
    assert_eq!(c.total(), 0);
    c.db.connection()
        .unwrap()
        .execute(
            "UPDATE tasks SET work_epoch=2,current_execution_id=NULL WHERE id=?1",
            [&c.t],
        )
        .unwrap();
    assert_eq!(c.total(), 0);
}
#[test]
fn wrong_state_and_foreign_resolution_do_not_make_evidence_valid() {
    let c = Case::new();
    let e = c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "当前成功");
    c.current(&e, "VERIFIED");
    let proof = c.proof(&e, true, true);
    c.db.connection()
        .unwrap()
        .execute(
            "UPDATE verifications SET state='another-state' WHERE id=?1",
            [&proof],
        )
        .unwrap();
    assert_eq!(c.total(), 0);
    c.db.connection()
        .unwrap()
        .execute("UPDATE verifications SET state='v1' WHERE id=?1", [&proof])
        .unwrap();
    assert_eq!(c.total(), 1);
    let failed = c.proof(&e, false, true);
    let old = c.run("SUCCESS", "2026-11-10T00:00:00.000Z", "旧执行");
    let old_proof = c.proof(&old, true, true);
    c.db.connection()
        .unwrap()
        .execute(
            "INSERT INTO verification_resolutions VALUES(?1,?2)",
            params![failed, old_proof],
        )
        .unwrap();
    assert_eq!(c.total(), 0);
}

#[test]
fn task_search_includes_all_statuses_without_executions_and_returns_task_fields() {
    let c = Case::new();
    let conn = c.db.connection().unwrap();
    let phase = new_id();
    conn.execute("INSERT INTO project_phases(id,project_id,name,created_at,updated_at) VALUES(?1,?2,'历史阶段',?3,?3)", params![phase,c.p,now()]).unwrap();
    for status in [
        "PLANNED",
        "IN_PROGRESS",
        "BLOCKED",
        "DEFERRED",
        "CANCELLED",
        "IMPLEMENTED",
        "VERIFIED",
        "ACCEPTED",
    ] {
        let id = new_id();
        conn.execute("INSERT INTO tasks(id,project_id,phase_id,title,description,status,block_reason,resume_status,created_at,updated_at) VALUES(?1,?2,?3,?4,'说明 100%_\\路径',?4,'历史阻塞原因','PLANNED',?5,?5)",params![id,c.p,phase,status,now()]).unwrap();
        let result = c.query(
            "history:tasks",
            json!({"project_id":c.p,"phase_id":phase,"status":status,"keyword":"说明 100%_\\路径"}),
        );
        assert_eq!(result["total"], 1);
        let item = &result["items"][0];
        assert_eq!(item["id"], id);
        assert_eq!(item["title"], status);
        assert_eq!(item["status"], status);
        assert_eq!(item["project_name"], "归档项目");
        assert_eq!(item["phase_name"], "历史阶段");
        assert_eq!(item["current_execution_id"], Value::Null);
        assert_eq!(item["work_epoch"], 1);
        assert_eq!(item["scope"], "");
        assert_eq!(item["revision"], 1);
    }
    assert_eq!(c.query("history:tasks", json!({}))["total"], 9);
    assert_eq!(
        c.query("history:tasks", json!({"keyword":"中文任务"}))["items"][0]["phase_name"],
        Value::Null
    );
    // Literal wildcard characters and SQL-shaped text must never broaden a search.
    assert_eq!(
        c.query("history:tasks", json!({"keyword":"' OR 1=1 --"}))["total"],
        0
    );
    assert_eq!(
        c.query("history:tasks", json!({"keyword":"100%_\\路径"}))["total"],
        9
    );
    assert_eq!(
        c.query("history:tasks", json!({"keyword":"100X_Y路径"}))["total"],
        0
    );
}

#[test]
fn task_search_stably_pages_tied_timestamps_and_keeps_empty_pages() {
    let c = Case::new();
    let mut ids = Vec::new();
    for i in 0..121 {
        let id = new_id();
        c.db.connection().unwrap().execute("INSERT INTO tasks(id,project_id,title,status,created_at,updated_at) VALUES(?1,?2,?3,'ACCEPTED','2026-11-11T00:00:00.000Z','2026-11-11T00:00:00.000Z')",params![id,c.p,format!("已验收 {i}")]).unwrap();
        ids.push(id);
    }
    let mut seen = Vec::new();
    for page in 1..=3 {
        let result = c.query("history:tasks", json!({"status":"ACCEPTED","page":page}));
        assert_eq!(result["total"], 121);
        assert_eq!(result["page"], page);
        assert_eq!(result["page_size"], 50);
        for item in result["items"].as_array().unwrap() {
            seen.push(item["id"].as_str().unwrap().to_owned());
        }
    }
    ids.reverse();
    assert_eq!(seen, ids);
    assert_eq!(
        c.query("history:tasks", json!({"status":"ACCEPTED","page":4}))["items"],
        json!([])
    );
    assert_eq!(
        c.query(
            "history:tasks",
            json!({"status":"ACCEPTED","page_size":100})
        )["items"]
            .as_array()
            .unwrap()
            .len(),
        100
    );
}

#[test]
fn task_search_validates_filters_and_never_changes_stored_records() {
    let c = Case::new();
    let conn = c.db.connection().unwrap();
    let other_project = new_id();
    let phase = new_id();
    conn.execute(
        "INSERT INTO projects(id,name,created_at,updated_at) VALUES(?1,'另一个项目',?2,?2)",
        params![other_project, now()],
    )
    .unwrap();
    conn.execute("INSERT INTO project_phases(id,project_id,name,created_at,updated_at) VALUES(?1,?2,'外来阶段',?3,?3)",params![phase,other_project,now()]).unwrap();
    let before = project_hub_core::common::all(conn, "SELECT * FROM tasks", []).unwrap();
    for input in [
        json!({"page":0}),
        json!({"page":1.5}),
        json!({"page":true}),
        json!({"page":9007199254740992_i64}),
        json!({"page_size":101}),
        json!({"page_size":null}),
        json!({"status":"DONE"}),
        json!({"project_id":"bad"}),
        json!({"phase_id":"bad"}),
        json!({"keyword":"x".repeat(1001)}),
        json!({"task_id":c.t}),
        json!({"outcome":"SUCCESS"}),
        json!({"from_time":"2026-11-11T00:00:00Z"}),
        json!([]),
    ] {
        assert_eq!(
            history::dispatch(conn, "history:tasks", input)
                .unwrap_err()
                .code,
            "INVALID_INPUT"
        );
    }
    assert_eq!(
        history::dispatch(
            conn,
            "history:tasks",
            json!({"project_id":c.p,"phase_id":phase})
        )
        .unwrap_err()
        .code,
        "BUSINESS_RULE"
    );
    assert_eq!(
        history::dispatch(conn, "history:tasks", json!({"phase_id":new_id()}))
            .unwrap_err()
            .code,
        "NOT_FOUND"
    );
    assert_eq!(
        c.query("history:tasks", json!({"phase_id":phase}))["total"],
        0
    );
    assert_eq!(
        c.query(
            "history:tasks",
            json!({"project_id":null,"phase_id":null,"status":null,"keyword":"  中文任务  "})
        )["total"],
        1
    );
    assert_eq!(
        c.query("history:tasks", json!({"keyword":"不存在"}))["total"],
        0
    );
    assert_eq!(
        project_hub_core::common::all(conn, "SELECT * FROM tasks", []).unwrap(),
        before
    );
}
#[test]
fn service_registers_the_two_read_only_commands_and_keeps_project_counts_consistent() {
    let c = Case::new();
    let e = c.run("SUCCESS", "2026-11-11T00:00:00.000Z", "当前执行");
    c.proof(&e, true, true);
    c.current(&e, "VERIFIED");
    let old = c.run("SUCCESS", "2026-11-10T00:00:00.000Z", "旧执行");
    c.proof(&old, false, true);
    assert_eq!(c.total(), 1);
    let mut service = project_hub_core::service::Service::new(
        Database::open(&c._dir.path().join("history.sqlite")).unwrap(),
    );
    assert_eq!(
        service.dispatch("history:executions", json!({})).unwrap()["total"],
        2
    );
    assert_eq!(
        service
            .dispatch("history:pending-acceptance", json!({}))
            .unwrap()["total"],
        1
    );
    assert_eq!(
        service.dispatch("projects:list", Value::Null).unwrap()[0]["pending_acceptance_count"],
        1
    );
}
