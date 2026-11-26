use project_hub_core::{
    database::{Database, APPLICATION_ID, SCHEMA_VERSION},
    paths::RuntimePaths,
    service::Service,
};
use rusqlite::Connection;
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

fn fixture() -> TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    tempfile::Builder::new()
        .prefix("中文-")
        .tempdir_in(base)
        .unwrap()
}
fn root(dir: &Path) {
    fs::write(dir.join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
}

#[test]
fn explicit_root_and_profiles_never_select_old_live() {
    let dir = fixture();
    root(dir.path());
    let dev = RuntimePaths::resolve(dir.path(), "dev", None).unwrap();
    assert!(dev.data_dir.ends_with("data/tauri/dev"));
    let candidate = RuntimePaths::resolve(dir.path(), "candidate", None).unwrap();
    assert!(candidate.data_dir.ends_with("data/tauri/candidate"));
    let live = RuntimePaths::resolve(dir.path(), "live", None).unwrap();
    assert!(live.data_dir.ends_with("data/tauri/live"));
    assert_ne!(candidate.data_dir, live.data_dir);
    assert_ne!(dev.data_dir, live.data_dir);
    let target = dir.path().join("artifacts/tmp/tauri/run-1");
    assert_eq!(
        RuntimePaths::resolve(dir.path(), "test", Some(&target))
            .unwrap()
            .data_dir,
        target
    );
    for path in [
        dir.path().join("data/live"),
        dir.path().join("data/dev"),
        dir.path().join("artifacts/tmp/tauri/../outside"),
    ] {
        assert!(RuntimePaths::resolve(dir.path(), "test", Some(&path)).is_err());
    }
    assert!(RuntimePaths::resolve(dir.path(), "test", None).is_err());
    assert!(RuntimePaths::resolve(dir.path(), "candidate", Some(&target)).is_err());
    assert!(RuntimePaths::resolve(dir.path(), "live", Some(&target)).is_err());
    assert!(RuntimePaths::resolve(dir.path(), "invalid", None).is_err());
    fs::remove_file(dir.path().join("package.json")).unwrap();
    assert!(RuntimePaths::resolve(dir.path(), "dev", None).is_err());
}

#[test]
fn real_database_settings_persist_and_validate_utf16() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let mut service = Service::new(Database::open(&file).unwrap());
    assert_eq!(
        service
            .database
            .connection()
            .unwrap()
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        SCHEMA_VERSION
    );
    assert_eq!(
        service
            .database
            .connection()
            .unwrap()
            .pragma_query_value(None, "application_id", |r| r.get::<_, i64>(0))
            .unwrap(),
        APPLICATION_ID
    );
    assert_eq!(
        service
            .dispatch("settings:get-startup-note", json!(null))
            .unwrap(),
        json!("")
    );
    let note = "🙂".repeat(500);
    service
        .dispatch("settings:set-startup-note", json!({"note":note}))
        .unwrap();
    for bad in [
        json!({"note":"🙂".repeat(501)}),
        json!({"note":3}),
        json!({"note":"x","sql":"DROP TABLE app_settings"}),
        json!(null),
    ] {
        assert_eq!(
            service
                .dispatch("settings:set-startup-note", bad)
                .unwrap_err()
                .code,
            "INVALID_INPUT"
        );
    }
    drop(service);
    let mut reopened = Service::new(Database::open(&file).unwrap());
    assert_eq!(
        reopened
            .dispatch("settings:get-startup-note", json!(null))
            .unwrap(),
        json!(note)
    );
    assert_eq!(
        reopened.dispatch("projects:list", json!(null)).unwrap(),
        json!([])
    );
    assert_eq!(
        reopened
            .dispatch("arbitrary:sql", json!({}))
            .unwrap_err()
            .code,
        "INVALID_INPUT"
    );
}

#[test]
fn live_wal_backup_is_independent_and_does_not_overwrite() {
    let dir = fixture();
    let file = dir.path().join("source.sqlite");
    let mut service = Service::new(Database::open(&file).unwrap());
    service
        .dispatch("settings:set-startup-note", json!({"note":"备份前🙂"}))
        .unwrap();
    let snapshot = dir.path().join("database.sqlite");
    service.database.snapshot(&snapshot).unwrap();
    assert!(service.database.snapshot(&snapshot).is_err());
    service
        .dispatch("settings:set-startup-note", json!({"note":"备份后"}))
        .unwrap();
    let mut restored = Service::new(Database::open(&snapshot).unwrap());
    assert_eq!(
        restored
            .dispatch("settings:get-startup-note", json!(null))
            .unwrap(),
        json!("备份前🙂")
    );
}

#[test]
fn v4_upgrade_preserves_data_and_creates_a_verified_recovery_copy() {
    let dir = fixture();
    let file = dir.path().join("old.sqlite");
    let conn = Connection::open(&file).unwrap();
    for sql in [
        include_str!("../migrations/001.sql"),
        include_str!("../migrations/002.sql"),
        include_str!("../migrations/003.sql"),
        include_str!("../migrations/004.sql"),
    ] {
        conn.execute_batch(sql).unwrap();
    }
    conn.pragma_update(None, "user_version", 4).unwrap();
    conn.pragma_update(None, "application_id", APPLICATION_ID)
        .unwrap();
    conn.execute("INSERT INTO app_settings VALUES ('initialization.startupNote','旧库文字','2026-11-10T00:00:00.000Z')",[]).unwrap();
    drop(conn);
    let mut service = Service::new(Database::open(&file).unwrap());
    assert_eq!(
        service
            .dispatch("settings:get-startup-note", json!(null))
            .unwrap(),
        json!("旧库文字")
    );
    let files: Vec<_> = fs::read_dir(dir.path().join("pre-upgrade"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "sqlite"))
        .collect();
    assert_eq!(files.len(), 1);
    let snapshot = Connection::open(&files[0]).unwrap();
    assert_eq!(
        snapshot
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        4
    );
}

#[test]
fn unrelated_newer_and_corrupt_databases_are_not_reinitialized() {
    let dir = fixture();
    for (name, sql) in [
        ("other.sqlite", "CREATE TABLE unrelated(value TEXT)"),
        (
            "newer.sqlite",
            "PRAGMA application_id=1346917698; PRAGMA user_version=99;",
        ),
    ] {
        let file = dir.path().join(name);
        let conn = Connection::open(&file).unwrap();
        conn.execute_batch(sql).unwrap();
        drop(conn);
        let before = fs::read(&file).unwrap();
        assert!(Database::open(&file).is_err());
        assert_eq!(fs::read(&file).unwrap(), before);
    }
    let file = dir.path().join("broken.sqlite");
    fs::write(&file, "not sqlite").unwrap();
    assert!(Database::open(&file).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "not sqlite");
}

#[test]
fn webdriver_switch_arguments_keep_paths_and_reject_unknown_or_duplicate_keys() {
    let dir = fixture();
    root(dir.path());
    let test = dir.path().join("artifacts/tmp/tauri/driver-run");
    let args = vec![
        format!("--projecthub-root={}", dir.path().display()),
        "--profile=test".into(),
        format!("--test-data-dir={}", test.display()),
    ];
    let (paths, testing) = RuntimePaths::from_args(args.clone()).unwrap();
    assert!(testing);
    assert_eq!(paths.data_dir, test);
    let mut bad = args.clone();
    bad.push("--profile=dev".into());
    assert!(RuntimePaths::from_args(bad).is_err());
    let mut bad = args;
    bad.push("--arbitrary=value".into());
    assert!(RuntimePaths::from_args(bad).is_err());
    assert!(RuntimePaths::from_args(vec!["--projecthub-root".into()]).is_err());
}

#[test]
fn closed_database_refuses_operations_instead_of_exposing_an_empty_database() {
    let dir = fixture();
    let mut service = Service::new(Database::open(&dir.path().join("app.sqlite")).unwrap());
    service.database.close().unwrap();
    assert_eq!(
        service
            .dispatch("settings:get-startup-note", json!(null))
            .unwrap_err()
            .code,
        "STORAGE_ERROR"
    );
}

#[test]
fn note_payload_must_be_an_object_not_a_positional_array() {
    let dir = fixture();
    let mut service = Service::new(Database::open(&dir.path().join("app.sqlite")).unwrap());
    assert_eq!(
        service
            .dispatch("settings:set-startup-note", json!(["not an object"]))
            .unwrap_err()
            .code,
        "INVALID_INPUT"
    );
}

#[test]
fn export_is_markdown_only_and_cannot_target_live_data_or_formal_packages() {
    let dir = fixture();
    root(dir.path());
    let own = dir.path().join("data/tauri/dev");
    std::fs::create_dir_all(&own).unwrap();
    let safe = dir.path().join("handoff.md");
    project_hub_core::paths::validate_export(dir.path(), &safe).unwrap();
    for target in [
        dir.path().join("handoff.sqlite"),
        own.join("file.md"),
        dir.path().join("data/live/handoff.md"),
        dir.path().join("release/stage-a-v0.1.0/file.md"),
    ] {
        if let Some(p) = target.parent() {
            std::fs::create_dir_all(p).unwrap();
        }
        assert!(project_hub_core::paths::validate_export(dir.path(), &target).is_err());
    }
}

#[test]
fn linked_database_is_rejected_before_any_sqlite_open_or_upgrade() {
    let dir = fixture();
    let source = dir.path().join("old.sqlite");
    let linked = dir.path().join("linked.sqlite");
    let db = Database::open(&source).unwrap();
    drop(db);
    let before = fs::read(&source).unwrap();
    fs::hard_link(&source, &linked).unwrap();
    assert!(Database::open(&linked).is_err());
    assert_eq!(fs::read(&source).unwrap(), before);
}
