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
        let data_dir = resolve_ancestor(&target)?;
        if !data_dir.starts_with(&allowed) || data_dir == allowed {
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
}

impl RuntimePaths {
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
