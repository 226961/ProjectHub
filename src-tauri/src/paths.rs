use crate::error::{AppError, AppResult};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub root: PathBuf,
    pub profile: String,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    /// 安装模式的保护边界；便携、开发和测试沿用原有根目录规则。
    pub installed: bool,
}

// Keep ordinary Windows paths for the existing renderer contract and OS dialogs.
fn canonical(path: &Path) -> AppResult<PathBuf> {
    let path = fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{unc}")));
        }
        if let Some(local) = value.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(local));
        }
    }
    Ok(path)
}
/// 解析路径最近的现存祖先并接回缺失后缀，返回去除 Windows 扩展前缀的真实路径；不创建目录，无法解析时返回错误。
pub(crate) fn resolve_ancestor(path: &Path) -> AppResult<PathBuf> {
    let mut base = path.to_path_buf();
    let mut missing = Vec::new();
    while !base.exists() {
        missing.push(
            base.file_name()
                .ok_or_else(|| AppError::invalid("无法解析数据路径"))?
                .to_os_string(),
        );
        if !base.pop() {
            return Err(AppError::invalid("无法解析数据路径"));
        }
    }
    let mut resolved = canonical(&base)?;
    for name in missing.into_iter().rev() {
        resolved.push(name);
    }
    Ok(resolved)
}
impl RuntimePaths {
    pub fn resolve(root: &Path, profile: &str, test_dir: Option<&Path>) -> AppResult<Self> {
        if !root.is_absolute() {
            return Err(AppError::invalid("必须显式提供绝对项目根路径"));
        }
        let root = canonical(root)?;
        let manifest: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(root.join("package.json"))?)?;
        if manifest.get("name").and_then(|x| x.as_str()) != Some("project-hub") {
            return Err(AppError::invalid(
                "不是 Project Hub 根目录；不会回退 AppData",
            ));
        }
        let (target, allowed) = match profile {
            "dev" | "candidate" | "live" if test_dir.is_none() => (
                root.join(match profile {
                    "dev" => "data/tauri/dev",
                    "candidate" => "data/tauri/candidate",
                    _ => "data/tauri/live",
                }),
                root.join("data/tauri"),
            ),
            "test" => (
                test_dir
                    .ok_or_else(|| AppError::invalid("测试模式必须指定独立绝对数据目录"))?
                    .to_path_buf(),
                root.join("artifacts/tmp/tauri"),
            ),
            _ => return Err(AppError::invalid("无效运行模式或数据目录参数")),
        };
        if !target.is_absolute()
            || target
                .components()
                .any(|c| matches!(c, Component::ParentDir))
        {
            return Err(AppError::invalid("数据路径必须绝对且不包含上级跳转"));
        }
        Self::with_data_dir(root, profile, &target, &allowed, false)
    }

    /// 使用 Windows 的每用户数据目录；程序根仅用于定位程序资源，不从当前目录推断。
    #[cfg(all(windows, feature = "nsis-installed"))]
    pub fn installed() -> AppResult<Self> {
        let executable = std::env::current_exe()?;
        let program_dir = executable
            .parent()
            .ok_or_else(|| AppError::storage("无法定位安装目录"))?;
        let local_data = dirs::data_local_dir()
            .ok_or_else(|| AppError::storage("无法定位 Windows 用户数据目录"))?;
        Self::resolve_installed(program_dir, &local_data)
    }

    /// 解析安装版的 live 路径，不创建目录，也不查找便携版数据。
    #[cfg(all(windows, feature = "nsis-installed"))]
    fn resolve_installed(program_dir: &Path, local_data: &Path) -> AppResult<Self> {
        let root = canonical(program_dir)?;
        let allowed = canonical(local_data)?;
        // 与 NSIS 的程序目录和可选 AppData 清理目标（bundle identifier）独立。
        let target = allowed.join("ProjectHubData/live");
        Self::with_data_dir(root, "live", &target, &allowed.join("ProjectHubData"), true)
    }

    /// 规范化数据和 WebView 路径，拒绝指向允许目录之外的链接。
    fn with_data_dir(
        root: PathBuf,
        profile: &str,
        target: &Path,
        allowed: &Path,
        installed: bool,
    ) -> AppResult<Self> {
        let data_dir = resolve_ancestor(target)?;
        if !data_dir.starts_with(allowed) || data_dir == allowed {
            return Err(AppError::invalid("拒绝旧正式目录、目录穿越或链接逃逸"));
        }
        let cache_dir = resolve_ancestor(&data_dir.join("webview"))?;
        if !cache_dir.starts_with(&data_dir) {
            return Err(AppError::invalid("WebView 缓存不能指向隔离目录以外"));
        }
        Ok(Self {
            root,
            profile: profile.to_owned(),
            data_dir,
            cache_dir,
            installed,
        })
    }
    pub fn prepare(&self) -> AppResult<()> {
        fs::create_dir_all(&self.data_dir)?;
        fs::create_dir_all(&self.cache_dir)?;
        if canonical(&self.data_dir)? != self.data_dir
            || canonical(&self.cache_dir)? != self.cache_dir
        {
            return Err(AppError::invalid("数据目录在初始化期间发生变化"));
        }
        Ok(())
    }
    /// 复核已存在的数据目录；外部工具调用不会创建数据目录或 WebView 缓存。
    pub(crate) fn check_existing_data_dir(&self) -> AppResult<()> {
        if !self.data_dir.is_dir() {
            return Err(AppError::storage("数据目录不存在，请先启动对应桌面端初始化"));
        }
        if canonical(&self.data_dir)? != self.data_dir {
            return Err(AppError::invalid("数据目录在启动后发生变化"));
        }
        Ok(())
    }

    pub fn database_path(&self) -> PathBuf {
        self.data_dir.join("project-hub.sqlite")
    }

    /// 校验桌面导出目标；安装版额外保护整个程序目录和独立数据目录。
    pub fn validate_desktop_export(&self, target: &Path, extension: &str) -> AppResult<()> {
        let installed_data = self.installed.then_some(self.data_dir.as_path());
        validate_export_target(&self.root, target, extension, installed_data)
    }
}

impl RuntimePaths {
    /// 从桌面启动参数解析路径；仅安装构建的无参启动使用安装库。
    pub fn for_desktop(args: impl IntoIterator<Item = String>) -> AppResult<Self> {
        let mut args = args.into_iter().peekable();
        #[cfg(all(windows, feature = "nsis-installed"))]
        if args.peek().is_none() {
            return Self::installed();
        }
        Self::from_args(args.by_ref()).map(|(paths, _)| paths)
    }

    pub fn from_args(args: impl IntoIterator<Item = String>) -> AppResult<(Self, bool)> {
        let mut args = args.into_iter();
        let mut root = None;
        let mut profile = None;
        let mut data = None;
        while let Some(arg) = args.next() {
            let (key, inline) = arg
                .split_once('=')
                .map_or((arg.as_str(), None), |(k, v)| (k, Some(v.to_owned())));
            let target = match key {
                "--projecthub-root" => &mut root,
                "--profile" => &mut profile,
                "--test-data-dir" => &mut data,
                _ => return Err(AppError::invalid(format!("不支持的启动参数：{key}"))),
            };
            if target.is_some() {
                return Err(AppError::invalid("启动参数重复"));
            }
            *target = Some(match inline {
                Some(value) => value,
                None => args
                    .next()
                    .ok_or_else(|| AppError::invalid("启动参数缺少值"))?,
            });
        }
        let root = PathBuf::from(
            root.ok_or_else(|| AppError::invalid("请使用项目内 Tauri 启动命令；缺少显式根路径"))?,
        );
        let profile =
            profile.ok_or_else(|| AppError::invalid("必须指定 dev/candidate/live/test 运行模式"))?;
        let data = data.map(PathBuf::from);
        Ok((
            Self::resolve(&root, &profile, data.as_deref())?,
            profile == "test",
        ))
    }

    /// 返回当前数据目录的稳定单实例锁标识（SHA-256 前 16 位十六进制），按根目录与运行模式独立隔离。
    pub fn instance_lock_key(&self) -> String {
        use sha2::{Digest, Sha256};
        let normalized = self.data_dir.to_string_lossy().to_ascii_lowercase();
        let digest = Sha256::digest(normalized.as_bytes());
        let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
        format!("ProjectHubTauri.{}.{}", self.profile, hex)
    }
}

pub fn independent_file(path: &Path) -> AppResult<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(AppError::storage(
            "数据库和清单必须是普通文件，不能使用符号链接",
        ));
    }
    if file_link_count(&fs::File::open(path)?)? != 1 {
        return Err(AppError::storage(
            "数据库和清单必须是独立文件，不能使用硬链接共享新旧数据",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn file_link_count(file: &fs::File) -> AppResult<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(file.metadata()?.nlink())
}

#[cfg(windows)]
fn file_link_count(file: &fs::File) -> AppResult<u64> {
    use std::{ffi::c_void, os::windows::io::AsRawHandle};
    // std's MetadataExt::number_of_links is still nightly-only. This narrow Win32
    // binding avoids adding a dependency; layout is BY_HANDLE_FILE_INFORMATION.
    #[repr(C)]
    #[derive(Default)]
    struct FileInformation {
        attributes: u32,
        creation_time: [u32; 2],
        access_time: [u32; 2],
        write_time: [u32; 2],
        volume_serial: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(
            handle: *mut c_void,
            information: *mut FileInformation,
        ) -> i32;
    }
    let mut information = FileInformation::default();
    // SAFETY: file owns a live handle, the writable buffer has the documented C
    // layout and remains valid for the synchronous call. No handle ownership moves.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(u64::from(information.links))
}

#[cfg(not(any(unix, windows)))]
fn file_link_count(_: &fs::File) -> AppResult<u64> {
    Err(AppError::storage("此平台无法验证恢复副本的文件隔离"))
}

pub fn validate_export(root: &Path, target: &Path) -> AppResult<()> {
    validate_export_format(root, target, "md")
}

/// 检查文件后缀与选定的格式一致，并拒绝管理器保护目录与链接目标。
pub fn validate_export_format(root: &Path, target: &Path, extension: &str) -> AppResult<()> {
    validate_export_target(root, target, extension, None)
}

/// 共用导出文件检查；安装模式直接保护程序与用户数据路径。
fn validate_export_target(
    root: &Path,
    target: &Path,
    extension: &str,
    installed_data: Option<&Path>,
) -> AppResult<()> {
    if !target.is_absolute()
        || target
            .components()
            .any(|c| matches!(c, Component::ParentDir))
        || !target.extension().is_some_and(|e| e.eq_ignore_ascii_case(extension))
    {
        return Err(AppError::invalid("请选择明确的 Markdown (.md) 或 JSON (.json) 导出文件"));
    }
    let root = canonical(root)?;
    let resolved = resolve_ancestor(target)?;
    if installed_data.is_some_and(|data| resolved.starts_with(data) || resolved.starts_with(&root)) {
        return Err(AppError::invalid("不能将文件导出到管理器数据或程序目录"));
    }
    for protected in [
        root.join("data"),
        root.join("release"),
        root.join(".git"),
        root.join("node_modules"),
    ] {
        if resolved.starts_with(protected) {
            return Err(AppError::invalid(
                "不能将交接快照导出到管理器数据或程序目录",
            ));
        }
    }
    match fs::symlink_metadata(target) {
        Ok(_) => independent_file(target)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

#[cfg(all(test, windows, feature = "nsis-installed"))]
mod installed_tests {
    use super::*;

    /// 同一用户的桌面与 MCP 共用库路径；不同程序目录不改变数据归属。
    #[test]
    fn installed_paths_keep_data_separate_and_preserve_explicit_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("安装目录");
        let other = temp.path().join("另一个程序目录");
        let local_data = temp.path().join("LocalAppData");
        for path in [&program, &other, &local_data] {
            fs::create_dir(path).unwrap();
        }
        let paths = RuntimePaths::resolve_installed(&program, &local_data).unwrap();
        let second = RuntimePaths::resolve_installed(&other, &local_data).unwrap();
        assert_eq!(
            paths.database_path(),
            canonical(&local_data).unwrap().join("ProjectHubData/live/project-hub.sqlite")
        );
        assert_eq!(paths.database_path(), second.database_path());
        assert_eq!(paths.instance_lock_key(), second.instance_lock_key());
        assert!(!paths.data_dir.exists());
        assert!(paths.validate_desktop_export(&program.join("report.md"), "md").is_err());
        assert!(paths.validate_desktop_export(&paths.data_dir.join("report.md"), "md").is_err());
        assert!(paths.validate_desktop_export(&temp.path().join("report.md"), "md").is_ok());

        fs::write(program.join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
        let portable = RuntimePaths::for_desktop([
            "--projecthub-root".into(),
            program.to_string_lossy().into_owned(),
            "--profile=live".into(),
        ]).unwrap();
        assert!(!portable.installed);
        assert_ne!(portable.instance_lock_key(), paths.instance_lock_key());
        assert!(RuntimePaths::for_desktop(["--profile=live".into()]).is_err());
    }
}
