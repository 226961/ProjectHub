use crate::{error::{AppError, AppResult}, paths::independent_file};
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}};
use uuid::Uuid;

/// 发布候选的内容摘要；调用方必须在守卫持锁期间提供并再次核对。
pub struct ReleaseHashes {
    pub executable: String,
    pub cli: String,
    pub mcp: String,
    pub launcher: String,
}

/// 返回独立普通文件的 SHA-256，不读取或修改数据库。
fn hash_file(path: &Path) -> AppResult<String> {
    independent_file(path)?;
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

/// 检查版本只包含三个数字段，避免通过版本号构造路径或脚本注入。
fn valid_version(value: &str) -> bool {
    let parts: Vec<_> = value.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.len() <= 9 && p.bytes().all(|b| b.is_ascii_digit()))
}

/// 在已持有数据库独占锁的发布守卫中提交新版本；只允许当前根下的唯一暂存目录。
/// 目标版本若已存在则拒绝，旧启动器以系统原子替换并保留独占备份；失败保留现场，不恢复数据库。
/// 调用方应在结果未知时检查目标目录、入口和备份，禁止自动重复提交。
pub(crate) fn commit(root: &Path, operation: Uuid, version: &str, hashes: &ReleaseHashes) -> AppResult<PathBuf> {
    if !cfg!(windows) { return Err(AppError::storage("正式切换仅支持经过验证的 Windows 文件操作")); }
    if !valid_version(version) { return Err(AppError::invalid("发布版本无效")); }
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(root.join("package.json"))?)?;
    if manifest["name"] != "project-hub" || manifest["version"] != version {
        return Err(AppError::invalid("发布版本与项目配置不一致"));
    }
    let release = root.join("release");
    let metadata = fs::symlink_metadata(&release)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() || fs::canonicalize(&release)?.parent() != Some(fs::canonicalize(root)?.as_path()) {
        return Err(AppError::storage("发布目录不是当前项目下的普通目录"));
    }
    let stage = release.join(format!(".stage-{operation}"));
    let stage_metadata = fs::symlink_metadata(&stage)?;
    if !stage_metadata.is_dir() || stage_metadata.file_type().is_symlink() || fs::canonicalize(&stage)?.parent() != Some(fs::canonicalize(&release)?.as_path()) {
        return Err(AppError::storage("发布暂存目录无效"));
    }
    let executable = stage.join("ProjectHubTauri.exe");
    let cli = stage.join("projecthub-cli.exe");
    let mcp = stage.join("projecthub-mcp.exe");
    if hash_file(&executable)? != hashes.executable || hash_file(&cli)? != hashes.cli || hash_file(&mcp)? != hashes.mcp {
        return Err(AppError::storage("暂存程序校验失败，旧入口未切换"));
    }
    let launcher = root.join("启动 ProjectHub.cmd");
    if hash_file(&launcher)? != hashes.launcher { return Err(AppError::storage("旧启动器已变化，拒绝切换")); }
    let destination = release.join(format!("tauri-v{version}"));
    let temporary = root.join(format!(".launcher-{operation}.tmp"));
    // 旧入口副本与数据库快照放在同一操作目录，便于回滚；守卫已创建该目录。
    let backup = root.join("data").join("backups").join(format!("release-{operation}")).join("启动 ProjectHub.cmd.backup");
    let launcher_text = format!("@echo off\r\nsetlocal\r\nset \"PROJECTHUB_EXE=%~dp0release\\tauri-v{version}\\ProjectHubTauri.exe\"\r\nif not exist \"%PROJECTHUB_EXE%\" (\r\n  echo ERROR: The official Tauri package is missing.\r\n  echo Expected: \"%PROJECTHUB_EXE%\"\r\n  echo No historical or development version will be launched.\r\n  exit /b 1\r\n)\r\nstart \"\" \"%PROJECTHUB_EXE%\" --projecthub-root \"%~dp0.\" --profile live\r\nif errorlevel 1 exit /b 1\r\nexit /b 0\r\n");
    let mut out = fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
    out.write_all(launcher_text.as_bytes())?;
    out.sync_all()?;
    drop(out);
    // 提前独占创建并同步旧入口副本；不得依赖 ReplaceFileW 的备份路径覆盖策略。
    let mut old = fs::File::open(&launcher)?;
    let mut archived = fs::OpenOptions::new().write(true).create_new(true).open(&backup)?;
    std::io::copy(&mut old, &mut archived)?;
    archived.sync_all()?;
    drop(archived);
    if hash_file(&backup)? != hashes.launcher { return Err(AppError::storage("旧启动器备份校验失败")); }
    move_directory_without_replace(&stage, &destination)?;
    if hash_file(&launcher)? != hashes.launcher {
        return Err(AppError::storage(format!("正式目录已准备，但启动器已变化；入口未切换：{}", destination.display())));
    }
    replace_launcher(&launcher, &temporary).map_err(|error| AppError::storage(format!("正式目录已准备，启动器切换失败或结果未知；请检查入口、临时文件和备份：{error}")))?;
    Ok(destination)
}

/// Windows 同卷移动目录，不允许覆盖已存在的目标。
#[cfg(windows)]
fn move_directory_without_replace(source: &Path, target: &Path) -> AppResult<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" { fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32; }
    let from: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0x8) } == 0 { return Err(std::io::Error::last_os_error().into()); }
    Ok(())
}
#[cfg(not(windows))]
fn move_directory_without_replace(_: &Path, _: &Path) -> AppResult<()> { Err(AppError::storage("当前平台不支持发布切换")) }

/// Windows 同目录原子替换启动器并保留旧文件；失败不删除旧入口。
#[cfg(windows)]
fn replace_launcher(target: &Path, replacement: &Path) -> AppResult<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" { fn ReplaceFileW(replaced: *const u16, replacement: *const u16, backup: *const u16, flags: u32, exclude: *mut std::ffi::c_void, reserved: *mut std::ffi::c_void) -> i32; }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let a=wide(target);let b=wide(replacement);
    if unsafe { ReplaceFileW(a.as_ptr(), b.as_ptr(), std::ptr::null(), 0, std::ptr::null_mut(), std::ptr::null_mut()) } == 0 { return Err(std::io::Error::last_os_error().into()); }
    Ok(())
}
#[cfg(not(windows))]
fn replace_launcher(_: &Path, _: &Path) -> AppResult<()> { Err(AppError::storage("当前平台不支持发布切换")) }
