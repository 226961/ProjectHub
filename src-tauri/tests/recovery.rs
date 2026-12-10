use project_hub_core::database::{
    recover_interrupted, validate_file, Database, APPLICATION_ID, SCHEMA_VERSION,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::json;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

const OPERATION: &str = "8c65811a-0932-4e73-b2c3-e45d871c1d80";

fn fixture() -> TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    tempfile::Builder::new()
        .prefix("恢复安全-")
        .tempdir_in(base)
        .unwrap()
}

// Build closed SQLite fixtures independently of Database::open and its recovery logic.
fn create_database(file: &Path, version: i64, note: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let conn = Connection::open(file).unwrap();
    for sql in [
        include_str!("../migrations/001.sql"),
        include_str!("../migrations/002.sql"),
        include_str!("../migrations/003.sql"),
        include_str!("../migrations/004.sql"),
        include_str!("../migrations/005.sql"),
    ]
    .iter()
    .take(version as usize)
    {
        conn.execute_batch(sql).unwrap();
    }
    conn.pragma_update(None, "user_version", version).unwrap();
    conn.pragma_update(None, "application_id", APPLICATION_ID)
        .unwrap();
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES ('initialization.startupNote', ?1, '2026-11-10T00:00:00.000Z')",
        [note],
    )
    .unwrap();
    conn.close().unwrap();
    assert_eq!(validate_file(file).unwrap(), version);
}

fn note(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = 'initialization.startupNote'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn recovery_file(dir: &Path) -> PathBuf {
    dir.join("restore-work")
        .join(OPERATION)
        .join("recovery.sqlite")
}

fn write_marker(dir: &Path, phase: &str, operation: &str) {
    fs::write(
        dir.join("restore-state.json"),
        serde_json::to_vec(&json!({"version": 1, "phase": phase, "operation": operation})).unwrap(),
    )
    .unwrap();
}

// Include empty directories as well as file bytes, so a refusal must be a true no-op.
fn fixture_tree(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn visit(root: &Path, dir: &Path, entries: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let relative = path.strip_prefix(root).unwrap().to_path_buf();
            // 数据库锁是跨进程稳定协调文件，不属于备份/恢复业务数据快照。
            if relative == Path::new("project-hub.sqlite.lock")
                || relative == Path::new("project-hub.sqlite.lock.gate")
            {
                continue;
            }
            if entry.file_type().unwrap().is_dir() {
                entries.insert(relative, None);
                visit(root, &path, entries);
            } else {
                assert!(entry.file_type().unwrap().is_file());
                entries.insert(relative, Some(fs::read(path).unwrap()));
            }
        }
    }
    let mut entries = BTreeMap::new();
    visit(root, root, &mut entries);
    entries
}

fn quarantine_dir(recovery: &Path) -> PathBuf {
    let dirs: Vec<_> = fs::read_dir(recovery.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap())
        .filter(|entry| entry.file_type().unwrap().is_dir())
        .map(|entry| entry.path())
        .collect();
    assert_eq!(dirs.len(), 1, "recovery must create exactly one quarantine");
    assert!(dirs[0]
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("interrupted-"));
    dirs.into_iter().next().unwrap()
}

#[test]
fn pending_rolls_back_even_valid_live_and_preserves_all_sqlite_sidecars() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let recovery = recovery_file(dir.path());
    create_database(&file, 5, "未提交的新值");
    create_database(&recovery, 5, "恢复前的值🙂");
    let live_before = fs::read(&file).unwrap();
    let recovery_before = fs::read(&recovery).unwrap();
    // Deliberately incomplete sidecars represent a crash, not an active SQLite writer.
    let sidecars = [
        ("-wal", b"interrupted WAL".as_slice()),
        ("-shm", b"interrupted SHM".as_slice()),
        ("-journal", b"interrupted rollback journal".as_slice()),
    ];
    for (suffix, bytes) in sidecars {
        fs::write(dir.path().join(format!("project-hub.sqlite{suffix}")), bytes).unwrap();
    }
    write_marker(dir.path(), "pending", OPERATION);

    recover_interrupted(&file).unwrap();

    assert_eq!(fs::read(&file).unwrap(), recovery_before);
    assert_eq!(fs::read(&recovery).unwrap(), recovery_before);
    assert!(!dir.path().join("restore-state.json").exists());
    let quarantine = quarantine_dir(&recovery);
    assert_eq!(fs::read_dir(&quarantine).unwrap().count(), 4);
    assert_eq!(
        fs::read(quarantine.join("project-hub.sqlite")).unwrap(),
        live_before
    );
    for (suffix, expected) in sidecars {
        let name = format!("project-hub.sqlite{suffix}");
        assert_eq!(fs::read(quarantine.join(&name)).unwrap(), expected);
        assert!(!dir.path().join(name).exists());
    }
    let after = fixture_tree(dir.path());
    recover_interrupted(&file).unwrap();
    assert_eq!(
        fixture_tree(dir.path()),
        after,
        "recovery must be idempotent"
    );
    let reopened = Database::open(&file).unwrap();
    assert_eq!(note(reopened.connection().unwrap()), "恢复前的值🙂");
}

#[test]
fn missing_main_with_orphan_journal_is_not_initialized() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let orphan = dir.path().join("project-hub.sqlite-journal");
    fs::write(&orphan, b"unresolved rollback evidence").unwrap();
    let error = Database::open(&file).err().expect("应拒绝建空库");
    assert!(error.message.contains("主文件缺失"));
    assert!(!file.exists());
    assert_eq!(fs::read(&orphan).unwrap(), b"unresolved rollback evidence");
}

#[test]
fn committed_keeps_valid_live_even_if_recovery_is_missing_or_corrupt() {
    for recovery_state in ["valid", "missing", "corrupt"] {
        let dir = fixture();
        let file = dir.path().join("project-hub.sqlite");
        let recovery = recovery_file(dir.path());
        create_database(&file, 5, "已提交的新值🙂");
        fs::create_dir_all(recovery.parent().unwrap()).unwrap();
        match recovery_state {
            "valid" => create_database(&recovery, 5, "不应回滚到此值"),
            "corrupt" => fs::write(&recovery, b"broken recovery point").unwrap(),
            "missing" => {}
            _ => unreachable!(),
        }
        write_marker(dir.path(), "committed", OPERATION);
        let recovery_before = fixture_tree(recovery.parent().unwrap());
        let mut expected = fixture_tree(dir.path());
        expected.remove(Path::new("restore-state.json"));

        recover_interrupted(&file).unwrap();

        assert_eq!(fixture_tree(dir.path()), expected, "{recovery_state}");
        // Replay the marker to cover the startup entry point, not only direct recovery.
        write_marker(dir.path(), "committed", OPERATION);
        let reopened = Database::open(&file).unwrap();
        assert_eq!(
            note(reopened.connection().unwrap()),
            "已提交的新值🙂",
            "{recovery_state}"
        );
        drop(reopened);
        assert!(!dir.path().join("restore-state.json").exists());
        assert_eq!(fixture_tree(recovery.parent().unwrap()), recovery_before);
    }
}

#[test]
fn open_rolls_back_pending_or_committed_when_new_live_is_missing_or_corrupt() {
    for (phase, live_exists) in [
        ("pending", false),
        ("pending", true),
        ("committed", false),
        ("committed", true),
    ] {
        let dir = fixture();
        let file = dir.path().join("project-hub.sqlite");
        let recovery = recovery_file(dir.path());
        create_database(&recovery, 5, "有效恢复点的值🙂");
        let recovery_before = fs::read(&recovery).unwrap();
        if live_exists {
            fs::write(&file, b"partially copied database").unwrap();
        }
        write_marker(dir.path(), phase, OPERATION);

        let reopened = Database::open(&file).unwrap();

        assert_eq!(note(reopened.connection().unwrap()), "有效恢复点的值🙂");
        drop(reopened);
        assert_eq!(validate_file(&file).unwrap(), project_hub_core::database::SCHEMA_VERSION);
        assert!(!dir.path().join("restore-state.json").exists());
        assert_eq!(fs::read(&recovery).unwrap(), recovery_before);
        let quarantine = quarantine_dir(&recovery);
        if live_exists {
            assert_eq!(fs::read_dir(&quarantine).unwrap().count(), 1);
            assert_eq!(
                fs::read(quarantine.join("project-hub.sqlite")).unwrap(),
                b"partially copied database"
            );
        } else {
            assert_eq!(fs::read_dir(&quarantine).unwrap().count(), 0);
        }
    }
}

#[test]
fn invalid_recovery_stops_without_creating_empty_live_or_changing_evidence() {
    for (phase, live_state) in [
        ("pending", "missing"),
        ("pending", "corrupt"),
        ("pending", "valid"),
        ("committed", "missing"),
        ("committed", "corrupt"),
    ] {
        for recovery_exists in [false, true] {
            let dir = fixture();
            let file = dir.path().join("project-hub.sqlite");
            let recovery = recovery_file(dir.path());
            fs::create_dir_all(recovery.parent().unwrap()).unwrap();
            if recovery_exists {
                fs::write(&recovery, b"unusable recovery point").unwrap();
            }
            match live_state {
                "valid" => create_database(&file, 5, "不能以有效新库绕过 pending 回滚"),
                "corrupt" => fs::write(&file, b"unusable live database").unwrap(),
                "missing" => {}
                _ => unreachable!(),
            }
            write_marker(dir.path(), phase, OPERATION);
            let before = fixture_tree(dir.path());
            let case =
                format!("phase={phase}, live={live_state}, recovery_exists={recovery_exists}");

            assert!(recover_interrupted(&file).is_err(), "{case}");
            assert_eq!(fixture_tree(dir.path()), before, "{case}");
            assert!(Database::open(&file).is_err(), "{case}");
            assert_eq!(fixture_tree(dir.path()), before, "{case}");
            assert_eq!(file.exists(), live_state != "missing", "{case}");
        }
    }
}

#[test]
fn marker_path_injection_is_rejected_before_any_file_is_changed() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let recovery = recovery_file(dir.path());
    // Even the would-be escape target is inside this test's private fixture directory.
    let injected_dir = dir.path().join("injected");
    create_database(&file, 5, "必须保留的原值");
    create_database(&recovery, 5, "合法操作的恢复点");
    create_database(
        &injected_dir.join("recovery.sqlite"),
        5,
        "不能被注入的恢复点",
    );
    let operations = [
        "../injected".to_owned(),
        "..\\injected".to_owned(),
        format!("{OPERATION}/../../injected"),
        injected_dir.to_string_lossy().into_owned(),
    ];
    for phase in ["pending", "committed"] {
        let mut markers: Vec<_> = operations
            .iter()
            .map(|operation| json!({"version": 1, "phase": phase, "operation": operation}))
            .collect();
        // Strict markers must also reject an extra path field with an otherwise valid UUID.
        markers.push(json!({
            "version": 1, "phase": phase, "operation": OPERATION,
            "recovery_path": injected_dir.join("recovery.sqlite")
        }));
        for marker in markers {
            fs::write(
                dir.path().join("restore-state.json"),
                serde_json::to_vec(&marker).unwrap(),
            )
            .unwrap();
            let before = fixture_tree(dir.path());

            assert!(recover_interrupted(&file).is_err(), "{marker}");
            assert_eq!(fixture_tree(dir.path()), before, "{marker}");
            assert!(Database::open(&file).is_err(), "{marker}");
            assert_eq!(fixture_tree(dir.path()), before, "{marker}");
        }
    }
}

#[test]
fn startup_rolls_back_hot_journal_before_upgrading_legacy_database() {
    const FIXTURE: &str = "PROJECTHUB_HOT_JOURNAL_TEST_DB";
    if let Some(path) = std::env::var_os(FIXTURE) {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
        // Force dirty pages to spill so SQLite must replay a hot journal after this exit.
        conn.execute_batch(
            "PRAGMA journal_mode=DELETE;
             PRAGMA synchronous=FULL;
             PRAGMA cache_size=8;
             BEGIN IMMEDIATE;
             UPDATE app_settings SET value='未提交' WHERE key='initialization.startupNote';
             PRAGMA user_version=5;
             INSERT INTO app_settings VALUES ('padding', hex(zeroblob(524288)), 'now');",
        ).unwrap();
        std::process::exit(17);
    }

    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    create_database(&file, 4, "升级前已提交的值");
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "startup_rolls_back_hot_journal_before_upgrading_legacy_database"])
        .env(FIXTURE, &file)
        .output()
        .unwrap();
    assert_eq!(child.status.code(), Some(17), "{child:?}");
    let journal = dir.path().join("project-hub.sqlite-journal");
    assert!(journal.is_file());
    let read_only = Connection::open_with_flags(&file, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let error = read_only
        .pragma_query_value(None, "quick_check", |row| row.get::<_, String>(0))
        .unwrap_err();
    assert_eq!(
        error.sqlite_error().unwrap().extended_code,
        rusqlite::ffi::SQLITE_READONLY_ROLLBACK
    );
    drop(read_only);

    let db = Database::open(&file).unwrap();
    assert_eq!(note(db.connection().unwrap()), "升级前已提交的值");
    assert_eq!(validate_file(&file).unwrap(), SCHEMA_VERSION);
    assert!(!journal.exists());
    let snapshot = fs::read_dir(dir.path().join("pre-upgrade")).unwrap().next().unwrap().unwrap().path();
    assert_eq!(validate_file(&snapshot).unwrap(), 4);
    let snapshot = Connection::open_with_flags(snapshot, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(note(&snapshot), "升级前已提交的值");
}

#[test]
fn failed_pre_upgrade_snapshot_setup_leaves_v4_unmodified() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    create_database(&file, 4, "旧 v4 的原值🙂");
    // A regular file blocks snapshot-directory creation on both Windows and Unix.
    // This deliberately exercises snapshot setup failure, not a mid-backup I/O failure.
    fs::write(
        dir.path().join("pre-upgrade"),
        b"do not overwrite this file",
    )
    .unwrap();
    let before = fixture_tree(dir.path());

    let error = Database::open(&file)
        .err()
        .expect("v4 must not open for migration when its recovery snapshot cannot be created");

    assert_eq!(error.code, "STORAGE_ERROR");
    assert_eq!(fixture_tree(dir.path()), before);
    let unchanged = Connection::open_with_flags(&file, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(
        unchanged
            .pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap(),
        4
    );
    assert_eq!(note(&unchanged), "旧 v4 的原值🙂");
    assert_eq!(
        unchanged.query_row(
            "SELECT count(*) FROM sqlite_master WHERE name IN ('decisions', 'decision_revisions')",
            [],
            |row| row.get::<_, i64>(0),
        ).unwrap(),
        0,
        "migration 005 must not run before the pre-upgrade snapshot is available"
    );
}
