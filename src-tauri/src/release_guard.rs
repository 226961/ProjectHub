use crate::{database::ReleaseDatabaseGuard, error::{AppError, AppResult}, paths::RuntimePaths};
use serde::Deserialize;
use serde_json::json;
use std::{fs, io::{self, BufRead, Read, Write}, path::Path, sync::mpsc, time::Duration};
use uuid::Uuid;

const MAX_MESSAGE: u64 = 4096;
const GUARD_WAIT: Duration = Duration::from_secs(120);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GuardCommand {
    version: u8,
    operation: String,
    action: String,
    release_version: Option<String>,
    executable_sha256: Option<String>,
    cli_sha256: Option<String>,
    mcp_sha256: Option<String>,
    launcher_sha256: Option<String>,
}

/// 发布守卫在创建快照后持续持锁，按协议取消或执行已校验的文件切换。
/// root 必须是 ProjectHub 绝对根路径，operation 为 UUID；异常或断管时释放锁并保留快照。
pub fn run(root: &Path, operation: &str) -> AppResult<()> {
    let operation = Uuid::parse_str(operation).map_err(|_| AppError::invalid("发布操作标识无效"))?;
    let paths = RuntimePaths::resolve(root, "live", None)?;
    paths.check_existing_data_dir()?;
    // 所有发布快照限定在根目录的 data/backups 内；拒绝链接目录与目录替换。
    let backups = paths.root.join("data").join("backups");
    match fs::create_dir(&backups) {
        Ok(()) => {},
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {},
        Err(error) => return Err(error.into()),
    }
    let metadata = fs::symlink_metadata(&backups)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(AppError::storage("发布备份目录必须是独立普通目录"));
    }
    let canonical_backups = fs::canonicalize(&backups)?;
    let canonical_data = fs::canonicalize(paths.root.join("data"))?;
    if canonical_backups.parent() != Some(canonical_data.as_path()) {
        return Err(AppError::storage("发布备份目录不属于当前数据根目录"));
    }
    let operation_dir = backups.join(format!("release-{operation}"));
    fs::create_dir(&operation_dir)?;
    let target = operation_dir.join("project-hub.sqlite");
    let guard = ReleaseDatabaseGuard::acquire(&paths.database_path(), &target, Duration::from_millis(1500))?;
    let ready = json!({"version":1,"operation":operation.to_string(),"status":"ready","schema_version":guard.snapshot_version,"snapshot":target});
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{ready}")?;
    stdout.flush()?;

    // 单独等待 stdin：父进程消失、消息过长或超时均不允许继续，进程退出释放 OS 锁。
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = io::stdin().lock().take(MAX_MESSAGE + 1).read_until(b'\n', &mut bytes);
        let _ = sender.send((result, bytes));
    });
    let (result, bytes) = receiver.recv_timeout(GUARD_WAIT)
        .map_err(|_| AppError::storage("发布守卫等待指令超时或输入中断"))?;
    result?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_MESSAGE || !bytes.ends_with(b"\n") {
        return Err(AppError::invalid("发布守卫指令缺失或过长"));
    }
    let command: GuardCommand = serde_json::from_slice(&bytes)?;
    if command.version != 1 || command.operation != operation.to_string() {
        return Err(AppError::invalid("发布守卫指令身份无效"));
    }
    if command.action == "abort" {
        writeln!(stdout, "{}", json!({"version":1,"operation":operation.to_string(),"status":"aborted"}))?;
    } else if command.action == "commit" {
        let hashes = crate::release_switch::ReleaseHashes {
            executable: command.executable_sha256.ok_or_else(|| AppError::invalid("缺少程序摘要"))?,
            cli: command.cli_sha256.ok_or_else(|| AppError::invalid("缺少 CLI 摘要"))?,
            mcp: command.mcp_sha256.ok_or_else(|| AppError::invalid("缺少 MCP 摘要"))?,
            launcher: command.launcher_sha256.ok_or_else(|| AppError::invalid("缺少启动器摘要"))?,
        };
        let version = command.release_version.ok_or_else(|| AppError::invalid("缺少发布版本"))?;
        let destination = crate::release_switch::commit(&paths.root, operation, &version, &hashes)?;
        writeln!(stdout, "{}", json!({"version":1,"operation":operation.to_string(),"status":"committed","directory":destination}))?;
    } else {
        return Err(AppError::invalid("发布守卫指令无效"));
    }
    stdout.flush()?;
    drop(guard);
    Ok(())
}
