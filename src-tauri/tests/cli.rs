use project_hub_core::{
    cli,
    common::new_id,
    database::{acquire_db_lock, Database, LockMode},
    paths::RuntimePaths,
    service::Service,
};
use serde_json::json;
use std::{fs, path::PathBuf};
use tempfile::TempDir;

fn fixture() -> TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    tempfile::Builder::new()
        .prefix("cli-")
        .tempdir_in(base)
        .unwrap()
}

#[test]
fn instance_lock_key_isolates_profiles_and_test_directories() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let live = RuntimePaths::resolve(dir.path(), "live", None).unwrap();
    let dev = RuntimePaths::resolve(dir.path(), "dev", None).unwrap();
    let candidate = RuntimePaths::resolve(dir.path(), "candidate", None).unwrap();
    let test_a = RuntimePaths::resolve(
        dir.path(),
        "test",
        Some(&dir.path().join("artifacts/tmp/tauri/a")),
    )
    .unwrap();
    let test_b = RuntimePaths::resolve(
        dir.path(),
        "test",
        Some(&dir.path().join("artifacts/tmp/tauri/b")),
    )
    .unwrap();
    let keys = [
        live.instance_lock_key(),
        dev.instance_lock_key(),
        candidate.instance_lock_key(),
        test_a.instance_lock_key(),
        test_b.instance_lock_key(),
    ];
    let unique: std::collections::HashSet<_> = keys.iter().collect();
    assert_eq!(unique.len(), keys.len());
    // 同一路径重复计算应稳定一致，保证同库单实例互斥有效。
    assert_eq!(
        live.instance_lock_key(),
        RuntimePaths::resolve(dir.path(), "live", None)
            .unwrap()
            .instance_lock_key()
    );
}

#[test]
fn cli_allows_normal_read_write_and_blocks_acceptance_and_restore() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let mut service = Service::new(Database::open(&file).unwrap());

    let status = cli::execute_on_service(&mut service, "system:status", json!(null)).unwrap();
    assert_eq!(status["runtime"], "cli");
    assert_eq!(status["schemaVersion"], status["expectedSchemaVersion"]);

    let project = cli::execute_on_service(
        &mut service,
        "projects:save",
        json!({"request_id": new_id(), "data": {"name": "CLI 协同测试"}}),
    )
    .unwrap();
    let project_id = project["id"].as_str().unwrap().to_owned();
    let task = cli::execute_on_service(
        &mut service,
        "projects:save-task",
        json!({"request_id": new_id(), "project_id": project_id, "data": {"title": "受控任务"}}),
    )
    .unwrap();
    let task_id = task["id"].as_str().unwrap().to_owned();

    cli::execute_on_service(
        &mut service,
        "projects:task-transition",
        json!({"request_id": new_id(), "project_id": project_id, "task_id": task_id, "expected_revision": 1, "status": "IN_PROGRESS", "reason": "CLI 开工"}),
    )
    .unwrap();

    // CLI 允许登记执行与验证
    let exec = cli::execute_on_service(
        &mut service,
        "flow:record",
        json!({
            "project_id": project_id,
            "task_id": task_id,
            "request_id": new_id(),
            "expected_revision": 2,
            "execution": {"actor": "CLI", "outcome": "SUCCESS", "summary": "完成实现", "state": "cli-v1"},
            "verification": {"method": "TEST", "scope": "全部", "state": "cli-v1", "passed": true, "covers_scope": true, "notes": "单测通过"}
        }),
    )
    .unwrap();
    let exec_id = exec["execution_id"].as_str().unwrap().to_owned();

    // CLI 硬性禁止提交人工验收
    let accept_err = cli::execute_on_service(
        &mut service,
        "flow:record",
        json!({
            "project_id": project_id,
            "task_id": task_id,
            "request_id": new_id(),
            "expected_revision": 3,
            "execution_id": exec_id,
            "acceptance": {"passed": true, "notes": "企图通过 CLI 验收"}
        }),
    )
    .unwrap_err();
    assert_eq!(accept_err.code, "FORBIDDEN_CLI");
    let transition_err = cli::execute_on_service(
        &mut service,
        "projects:task-transition",
        json!({"request_id":new_id(), "project_id":project_id, "task_id":task_id,
            "expected_revision":3, "status":"ACCEPTED", "reason":"企图直接验收"}),
    )
    .unwrap_err();
    assert_eq!(transition_err.code, "FORBIDDEN_CLI");

    // 确认任务仍停在 VERIFIED，未被 CLI 推进为 ACCEPTED
    let flow = cli::execute_on_service(
        &mut service,
        "flow:detail",
        json!({"project_id": project_id, "task_id": task_id}),
    )
    .unwrap();
    assert_eq!(flow["task"]["status"], "VERIFIED");
    assert_eq!(flow["acceptances"].as_array().unwrap().len(), 0);

    // 禁止桌面弹窗和恢复备份频道
    for channel in [
        "data:restore",
        "data:restore-preview",
        "data:backup",
        "projects:choose-directory",
        "flow:snapshot-copy",
    ] {
        let err = cli::execute_on_service(&mut service, channel, json!(null)).unwrap_err();
        assert_eq!(err.code, "FORBIDDEN_CLI", "channel={channel}");
    }
}

#[test]
fn exclusive_maintenance_lock_blocks_cli_until_released() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let data_dir = dir.path().join("artifacts/tmp/tauri/cli-lock");
    let paths = RuntimePaths::resolve(dir.path(), "test", Some(&data_dir)).unwrap();
    paths.prepare().unwrap();
    let exclusive = acquire_db_lock(
        &paths.database_path(),
        LockMode::Exclusive,
        std::time::Duration::from_millis(100),
    )
    .unwrap();
    let command = || cli::CliCommand {
        root: dir.path().to_path_buf(),
        profile: "test".into(),
        test_data_dir: Some(data_dir.clone()),
        channel: "projects:list".into(),
        input: json!(null),
    };
    let err = cli::execute(command()).unwrap_err();
    assert_eq!(err.code, "STORAGE_ERROR");
    assert!(!paths.database_path().exists(), "锁冲突必须在初始化前拒绝");
    drop(exclusive);
    assert_eq!(cli::execute(command()).unwrap(), json!([]));
}

#[test]
fn child_process_cli_cannot_open_database_during_exclusive_maintenance() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let data_dir = dir.path().join("artifacts/tmp/tauri/cli-child-lock");
    let paths = RuntimePaths::resolve(dir.path(), "test", Some(&data_dir)).unwrap();
    paths.prepare().unwrap();
    let exclusive = acquire_db_lock(
        &paths.database_path(),
        LockMode::Exclusive,
        std::time::Duration::from_millis(100),
    )
    .unwrap();
    let child = || {
        std::process::Command::new(env!("CARGO_BIN_EXE_projecthub-cli"))
            .args([
                "--projecthub-root",
                dir.path().to_str().unwrap(),
                "--profile",
                "test",
                "--test-data-dir",
                data_dir.to_str().unwrap(),
                "projects:list",
            ])
            .output()
            .unwrap()
    };
    let blocked = child();
    assert!(!blocked.status.success());
    let body: serde_json::Value = serde_json::from_slice(&blocked.stdout).unwrap();
    assert_eq!(body["error"]["code"], "STORAGE_ERROR");
    assert!(!paths.database_path().exists());
    drop(exclusive);
    let allowed = child();
    assert!(
        allowed.status.success(),
        "{}",
        String::from_utf8_lossy(&allowed.stderr)
    );
    let body: serde_json::Value = serde_json::from_slice(&allowed.stdout).unwrap();
    assert_eq!(body["value"], json!([]));
}

#[test]
fn snapshot_keeps_original_schema_and_refuses_pending_restore() {
    use project_hub_core::database::{validate_file, APPLICATION_ID, MIGRATIONS};
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let data_dir = dir.path().join("artifacts/tmp/tauri/cli-snapshot");
    fs::create_dir_all(&data_dir).unwrap();
    let file = data_dir.join("project-hub.sqlite");
    let original = rusqlite::Connection::open(&file).unwrap();
    original.execute_batch(MIGRATIONS[0]).unwrap();
    original
        .pragma_update(None, "application_id", APPLICATION_ID)
        .unwrap();
    original.pragma_update(None, "user_version", 1).unwrap();
    drop(original);
    let before = fs::read(&file).unwrap();
    let snapshot = |target: &std::path::Path| {
        cli::execute(cli::CliCommand {
            root: dir.path().to_path_buf(),
            profile: "test".into(),
            test_data_dir: Some(data_dir.clone()),
            channel: "system:snapshot".into(),
            input: json!({"target":target}),
        })
    };
    let target = dir.path().join("snapshot.sqlite");
    snapshot(&target).unwrap();
    assert_eq!(validate_file(&target).unwrap(), 1);
    assert_eq!(fs::read(&file).unwrap(), before);
    assert!(!data_dir.join("pre-upgrade").exists());
    let marker = data_dir.join("restore-state.json");
    fs::write(&marker, b"unfinished restore").unwrap();
    let blocked_target = dir.path().join("blocked.sqlite");
    assert_eq!(snapshot(&blocked_target).unwrap_err().code, "STORAGE_ERROR");
    assert!(!blocked_target.exists());
    assert_eq!(fs::read(marker).unwrap(), b"unfinished restore");
}

#[test]
fn cli_end_to_end_parse_and_execute_on_isolated_test_profile() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let data_dir = dir.path().join("artifacts/tmp/tauri/cli-run");
    let cmd = cli::parse_args(vec![
        format!("--projecthub-root={}", dir.path().display()),
        "--profile=test".into(),
        format!("--test-data-dir={}", data_dir.display()),
        "projects:list".into(),
    ])
    .unwrap();
    assert_eq!(cli::execute(cmd).unwrap(), json!([]));
    assert!(data_dir.join("project-hub.sqlite").exists());
}
