use project_hub_core::{common, database::Database};
use serde_json::json;
use std::{fs, path::PathBuf};

#[test]
fn structural_replay_returns_the_old_result_before_running_revision_checks() {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    let dir = tempfile::tempdir_in(base).unwrap();
    let mut db = Database::open(&dir.path().join("app.sqlite")).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let legacy =
        format!(r#"{{"data":{{"z":null,"a":[1,2]}},"request_id":"{id}","expected_revision":1}}"#);
    db.connection().unwrap().execute("INSERT INTO mutation_requests VALUES (?1,'test.write',?2,'{\"id\":\"old\"}','2026-11-10T00:00:00.000Z')",rusqlite::params![id,legacy]).unwrap();
    let input = json!({"request_id":id,"expected_revision":1,"data":{"a":[1,2],"z":null}});
    let result = common::command(db.connection_mut().unwrap(), "test.write", &input, |_| {
        panic!("cached result must precede revision check")
    })
    .unwrap();
    assert_eq!(result, json!({"id":"old"}));
    let changed = json!({"request_id":id,"expected_revision":1,"data":{"a":[2,1],"z":null}});
    assert_eq!(
        common::command(
            db.connection_mut().unwrap(),
            "test.write",
            &changed,
            |_| panic!()
        )
        .unwrap_err()
        .code,
        "CONFLICT"
    );
    assert_eq!(
        common::command(db.connection_mut().unwrap(), "other", &input, |_| panic!())
            .unwrap_err()
            .code,
        "CONFLICT"
    );
}
#[test]
fn text_and_uuid_match_js_contract_boundaries() {
    let mut text = "\u{feff} 中文🙂 \u{feff}".to_string();
    common::text(&mut text, 1, 4).unwrap();
    assert_eq!(text, "中文🙂");
    assert!(common::text(&mut "🙂".repeat(3), 1, 5).is_err());
    assert!(common::id("00000000-0000-0000-0000-000000000000").is_ok());
    assert!(common::id("00000000000000000000000000000000").is_err());
    assert!(common::id("8c65811a-0932-9e73-b2c3-e45d871c1d80").is_err());
}

/// 响应丢失后的只读回执查询：校验允许的操作与项目/任务归属，不泄露其他请求。
#[test]
fn mutation_receipt_is_read_only_and_scope_checked() {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent().unwrap().join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    let dir = tempfile::tempdir_in(base).unwrap();
    let db = Database::open(&dir.path().join("app.sqlite")).unwrap();
    let project = common::new_id();
    let other_project = common::new_id();
    let task = common::new_id();
    let other_task = common::new_id();

    let insert = |request: &str, operation: &str, payload: &str, result: &str| {
        db.connection().unwrap().execute(
            "INSERT INTO mutation_requests VALUES (?1,?2,?3,?4,'2026-11-21T00:00:00.000Z')",
            rusqlite::params![request, operation, payload, result],
        ).unwrap();
    };

    // 允许的项目级操作均返回原回执，新增上下文与项目状态查询仍须隔离项目和操作。
    let operations = ["task.save", "requirement.save", "memory.issue-save", "memory.session-save", "context.save", "project.status"];
    let mut requests = Vec::new();
    for operation in operations {
        let request = common::new_id();
        requests.push(request.clone());
        insert(&request, operation, &json!({"request_id":request,"project_id":project}).to_string(), &json!({"id":"record-1"}).to_string());
        let result = common::mutation_receipt(db.connection().unwrap(), operation, &request, &project, None).unwrap();
        assert_eq!(result, json!({"id":"record-1"}));
        assert_eq!(common::mutation_receipt(db.connection().unwrap(), operation, &request, &other_project, None).unwrap_err().code, "NOT_FOUND");
        assert_eq!(common::mutation_receipt(db.connection().unwrap(), operation, &common::new_id(), &project, None).unwrap_err().code, "NOT_FOUND");
        let other_operation = if operation == "task.save" { "context.save" } else { "task.save" };
        assert_eq!(common::mutation_receipt(db.connection().unwrap(), other_operation, &request, &project, None).unwrap_err().code, "NOT_FOUND");
    }

    // 快照额外校验 task_id；归属不符统一 NOT_FOUND。
    let snapshot_request = common::new_id();
    insert(&snapshot_request, "snapshot.save", &json!({"request_id":snapshot_request,"project_id":project,"task_id":task}).to_string(), &json!({"id":"snapshot-1"}).to_string());
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "snapshot.save", &snapshot_request, &project, Some(&task)).unwrap(), json!({"id":"snapshot-1"}));
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "snapshot.save", &snapshot_request, &project, Some(&other_task)).unwrap_err().code, "NOT_FOUND");
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "snapshot.save", &snapshot_request, &other_project, Some(&task)).unwrap_err().code, "NOT_FOUND");

    // 非快照无需 task_id 也能查，但错项目/错操作/不存在的请求均 NOT_FOUND。
    let first = &requests[0];
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "task.save", first, &other_project, None).unwrap_err().code, "NOT_FOUND");
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "requirement.save", first, &project, None).unwrap_err().code, "NOT_FOUND");
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "task.save", &common::new_id(), &project, None).unwrap_err().code, "NOT_FOUND");

    // 不在白名单的操作直接拒绝，避免探测其他写入回执。
    let forbidden = common::new_id();
    insert(&forbidden, "flow:record", &json!({"request_id":forbidden,"project_id":project}).to_string(), &json!({"id":"secret"}).to_string());
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "flow:record", &forbidden, &project, None).unwrap_err().code, "INVALID_INPUT");

    // 回执数据损坏返回 STORAGE_ERROR，不伪装成未找到。
    let broken = common::new_id();
    insert(&broken, "task.save", "not-json", &json!({"id":"x"}).to_string());
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "task.save", &broken, &project, None).unwrap_err().code, "STORAGE_ERROR");
    let broken_result = common::new_id();
    insert(&broken_result, "task.save", &json!({"request_id":broken_result,"project_id":project}).to_string(), "not-json");
    assert_eq!(common::mutation_receipt(db.connection().unwrap(), "task.save", &broken_result, &project, None).unwrap_err().code, "STORAGE_ERROR");

    // 查询是只读的：回执行数不因查询变化。
    let count: i64 = db.connection().unwrap().query_row("SELECT COUNT(*) FROM mutation_requests", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 10);
}
