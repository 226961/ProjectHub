use project_hub_core::database::{acquire_db_lock, validate_file, Database, LockMode, ReleaseDatabaseGuard, APPLICATION_ID, MIGRATIONS};
use std::{fs, io::{BufRead, BufReader, Write}, path::PathBuf, process::{Command, Stdio}, time::Duration};
use tempfile::TempDir;

/// 为发布守卫测试创建隔离目录，不访问工作区正式数据。
fn fixture() -> TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    tempfile::Builder::new().prefix("release-guard-").tempdir_in(base).unwrap()
}

/// 启动真实 CLI 守卫，确认快照完成后仍保持跨进程独占锁；返回子进程和协议读取器。
fn start_guard(root: &std::path::Path, operation: &str) -> (std::process::Child, BufReader<std::process::ChildStdout>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_projecthub-cli"))
        .arg("--release-guard-v1").arg(root).arg(operation)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    let ready: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(ready["status"], "ready");
    assert_eq!(ready["operation"], operation);
    (child, output)
}

#[test]
fn child_guard_holds_lock_until_abort_or_parent_disconnect() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let live = dir.path().join("data/tauri/live");
    fs::create_dir_all(&live).unwrap();
    let file = live.join("project-hub.sqlite");
    drop(Database::open(&file).unwrap());
    let operation = uuid::Uuid::new_v4().to_string();
    let (mut child, mut output) = start_guard(dir.path(), &operation);
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(50)).is_err());
    let other = Command::new(env!("CARGO_BIN_EXE_projecthub-cli"))
        .arg("--projecthub-root").arg(dir.path()).arg("projects:list").output().unwrap();
    assert!(!other.status.success());
    let second = Command::new(env!("CARGO_BIN_EXE_projecthub-cli"))
        .arg("--release-guard-v1").arg(dir.path()).arg(uuid::Uuid::new_v4().to_string())
        .stdin(Stdio::null()).output().unwrap();
    assert!(!second.status.success());
    let command = serde_json::json!({"version":1,"operation":operation,"action":"abort"});
    writeln!(child.stdin.as_mut().unwrap(), "{command}").unwrap();
    let mut line = String::new();output.read_line(&mut line).unwrap();
    let aborted: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(aborted["status"], "aborted");
    assert!(child.wait().unwrap().success());
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(100)).is_ok());

    let (mut child, _output) = start_guard(dir.path(), &uuid::Uuid::new_v4().to_string());
    drop(child.stdin.take());
    assert!(!child.wait().unwrap().success());
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(100)).is_ok());
}

/// 创建只含合成程序、启动器和数据库的发布测试根，返回守卫与提交参数。
#[cfg(windows)]
fn switch_fixture() -> (TempDir, String, std::process::Child, BufReader<std::process::ChildStdout>, serde_json::Value) {
    use sha2::{Digest, Sha256};
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub","version":"1.1.0"}"#).unwrap();
    let live = dir.path().join("data/tauri/live");fs::create_dir_all(&live).unwrap();
    drop(Database::open(&live.join("project-hub.sqlite")).unwrap());
    let operation = uuid::Uuid::new_v4().to_string();
    let stage = dir.path().join("release").join(format!(".stage-{operation}"));fs::create_dir_all(&stage).unwrap();
    let exe = b"synthetic desktop";let cli = b"synthetic cli";let mcp = b"synthetic mcp";let launcher = b"original launcher";
    fs::write(stage.join("ProjectHubTauri.exe"), exe).unwrap();fs::write(stage.join("projecthub-cli.exe"), cli).unwrap();fs::write(stage.join("projecthub-mcp.exe"), mcp).unwrap();
    fs::write(dir.path().join("启动 ProjectHub.cmd"), launcher).unwrap();
    let hash = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));
    let cmd = serde_json::json!({"version":1,"operation":operation,"action":"commit","release_version":"1.1.0","executable_sha256":hash(exe),"cli_sha256":hash(cli),"mcp_sha256":hash(mcp),"launcher_sha256":hash(launcher)});
    let (child, output) = start_guard(dir.path(), &operation);
    (dir, operation, child, output, cmd)
}

/// 使用 Windows 真实移动和替换接口，核对锁内切换及旧入口备份。
#[test]
#[cfg(windows)]
fn child_guard_commits_without_overwriting_and_archives_launcher() {
    let (dir, operation, mut child, mut output, command) = switch_fixture();
    writeln!(child.stdin.as_mut().unwrap(), "{command}").unwrap();
    let mut line = String::new();output.read_line(&mut line).unwrap();
    let response: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(response["status"], "committed");assert!(child.wait().unwrap().success());
    assert_eq!(fs::read(dir.path().join("release/tauri-v1.1.0/ProjectHubTauri.exe")).unwrap(), b"synthetic desktop");
    assert_eq!(fs::read(dir.path().join("release/tauri-v1.1.0/projecthub-mcp.exe")).unwrap(), b"synthetic mcp");
    assert_eq!(fs::read(dir.path().join(format!("data/backups/release-{operation}/启动 ProjectHub.cmd.backup"))).unwrap(), b"original launcher");
    assert!(fs::read_to_string(dir.path().join("启动 ProjectHub.cmd")).unwrap().contains("tauri-v1.1.0"));
}

#[test]
#[cfg(windows)]
fn child_guard_does_not_overwrite_existing_release() {
    let (dir, _operation, mut child, _output, command) = switch_fixture();
    let destination = dir.path().join("release/tauri-v1.1.0");fs::create_dir(&destination).unwrap();
    fs::write(destination.join("ProjectHubTauri.exe"), b"existing").unwrap();
    writeln!(child.stdin.as_mut().unwrap(), "{command}").unwrap();
    assert!(!child.wait().unwrap().success());
    assert_eq!(fs::read(destination.join("ProjectHubTauri.exe")).unwrap(), b"existing");
    assert_eq!(fs::read(dir.path().join("启动 ProjectHub.cmd")).unwrap(), b"original launcher");
}

/// 守卫持锁后暂存程序或旧启动器被改动，均拒绝提交，且不生成正式目录、不改入口。
#[test]
#[cfg(windows)]
fn child_guard_rejects_tampered_stage_or_launcher() {
    for tamper in ["stage", "mcp", "launcher"] {
        let (dir, operation, mut child, _output, command) = switch_fixture();
        let launcher = dir.path().join("启动 ProjectHub.cmd");
        if tamper == "stage" {
            fs::write(dir.path().join(format!("release/.stage-{operation}/ProjectHubTauri.exe")), b"tampered").unwrap();
        } else if tamper == "mcp" {
            fs::write(dir.path().join(format!("release/.stage-{operation}/projecthub-mcp.exe")), b"tampered mcp").unwrap();
        } else {
            fs::write(&launcher, b"changed launcher").unwrap();
        }
        writeln!(child.stdin.as_mut().unwrap(), "{command}").unwrap();
        assert!(!child.wait().unwrap().success(), "{tamper}");
        assert!(!dir.path().join("release/tauri-v1.1.0").exists(), "{tamper}");
        assert!(dir.path().join(format!("release/.stage-{operation}")).exists(), "{tamper}");
        let expected: &[u8] = if tamper == "launcher" { b"changed launcher" } else { b"original launcher" };
        assert_eq!(fs::read(&launcher).unwrap(), expected, "{tamper}");
        let file = dir.path().join("data/tauri/live/project-hub.sqlite");
        assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(100)).is_ok(), "{tamper}");
    }
}

#[test]
fn child_guard_rejects_invalid_commit_and_releases_lock() {
    let dir = fixture();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let live = dir.path().join("data/tauri/live");
    fs::create_dir_all(&live).unwrap();
    let file = live.join("project-hub.sqlite");
    drop(Database::open(&file).unwrap());
    let operation = uuid::Uuid::new_v4().to_string();
    let (mut child, _output) = start_guard(dir.path(), &operation);
    let command = serde_json::json!({"version":1,"operation":operation,"action":"commit"});
    writeln!(child.stdin.as_mut().unwrap(), "{command}").unwrap();
    assert!(!child.wait().unwrap().success());
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(100)).is_ok());
}

#[test]
fn snapshot_under_exclusive_lock_preserves_old_schema_and_blocks_access() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let conn = rusqlite::Connection::open(&file).unwrap();
    conn.execute_batch(MIGRATIONS[0]).unwrap();
    conn.pragma_update(None, "application_id", APPLICATION_ID).unwrap();
    conn.pragma_update(None, "user_version", 1).unwrap();
    drop(conn);
    let before = fs::read(&file).unwrap();
    let target = dir.path().join("snapshot.sqlite");
    let guard = ReleaseDatabaseGuard::acquire(&file, &target, Duration::from_millis(100)).unwrap();
    assert_eq!(guard.snapshot_version, 1);
    assert_eq!(validate_file(&target).unwrap(), 1);
    assert_eq!(fs::read(&file).unwrap(), before);
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(50)).is_err());
    assert!(ReleaseDatabaseGuard::acquire(&file, &dir.path().join("second.sqlite"), Duration::from_millis(50)).is_err());
    drop(guard);
    assert!(acquire_db_lock(&file, LockMode::Shared, Duration::from_millis(100)).is_ok());
}

#[test]
fn guard_refuses_existing_or_corrupt_snapshot_and_live_database() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    drop(Database::open(&file).unwrap());
    let target = dir.path().join("existing.sqlite");
    fs::write(&target, b"existing backup").unwrap();
    assert!(ReleaseDatabaseGuard::acquire(&file, &target, Duration::from_millis(100)).is_err());
    assert_eq!(fs::read(&target).unwrap(), b"existing backup");
    let bad = fixture();
    let corrupt = bad.path().join("project-hub.sqlite");
    fs::write(&corrupt, b"not sqlite").unwrap();
    assert!(ReleaseDatabaseGuard::acquire(&corrupt, &bad.path().join("snapshot.sqlite"), Duration::from_millis(100)).is_err());
    assert_eq!(fs::read(&corrupt).unwrap(), b"not sqlite");
    assert!(!bad.path().join("snapshot.sqlite").exists());
}

#[test]
fn guard_refuses_missing_database_and_unfinished_restore() {
    let dir = fixture();
    let file = dir.path().join("project-hub.sqlite");
    let target = dir.path().join("snapshot.sqlite");
    fs::write(dir.path().join("project-hub.sqlite-journal"), b"retained").unwrap();
    assert!(ReleaseDatabaseGuard::acquire(&file, &target, Duration::from_millis(100)).is_err());
    assert_eq!(fs::read(dir.path().join("project-hub.sqlite-journal")).unwrap(), b"retained");
    assert!(!file.exists());
    // 独立目录避免测试删除侧车文件。
    let next = fixture();
    let file = next.path().join("project-hub.sqlite");
    drop(Database::open(&file).unwrap());
    fs::write(next.path().join("restore-state.json"), b"pending").unwrap();
    assert!(ReleaseDatabaseGuard::acquire(&file, &next.path().join("snapshot.sqlite"), Duration::from_millis(100)).is_err());
    assert_eq!(fs::read(next.path().join("restore-state.json")).unwrap(), b"pending");
}
