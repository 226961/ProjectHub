use project_hub_core::{
    common as c,
    error::{AppError, AppResult},
    lifecycle,
    service::Service,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::Mutex,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectKey {
    project_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryRequest {
    project_id: String,
    #[serde(default)]
    before: Option<String>,
    #[serde(default = "default_history_page_size")]
    page_size: usize,
    #[serde(default)]
    commit: Option<String>,
}
fn default_history_page_size() -> usize {
    50
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    token: String,
    confirmed: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Relink {
    project_id: String,
    request_id: String,
    #[serde(deserialize_with = "c::integer")]
    expected_revision: i64,
    directory: String,
    confirmed_same_project: bool,
}

fn no_input(value: &Value) -> AppResult<()> {
    if !value.is_null() {
        return Err(AppError::invalid("此命令不接受参数"));
    }
    Ok(())
}

fn lock_service(service: &Mutex<Service>) -> AppResult<std::sync::MutexGuard<'_, Service>> {
    service
        .lock()
        .map_err(|_| AppError::storage("数据库连接状态异常，请退出后重试"))
}

/// 生成只读快照后释放 Service 锁，完成 Git/模型调用后再确认结果仍对应当前任务修订，并尽量落库观测指标。
pub fn check_evidence(root: &Path, service_lock: &Mutex<Service>, raw: Value) -> AppResult<Value> {
    let input = project_hub_core::ai_evidence::CheckInput::parse(raw)?;
    let retrieved_count = input.retrieved_count() as i64;
    let context = {
        let service = lock_service(service_lock)?;
        input.capture(service.database.connection()?)?
    };
    let worker_res = project_hub_core::ai_worker::check(root, context.into_request());
    let service = lock_service(service_lock)?;
    let conn = service.database.connection()?;
    match worker_res {
        Ok(result) => {
            let usage = &result["usage"];
            project_hub_core::ai_observability::record_best_effort(
                conn,
                &project_hub_core::ai_observability::AiCallRecord {
                    project_id: Some(&input.project_id),
                    task_id: Some(&input.task_id),
                    call_type: "CHECK_EVIDENCE",
                    mode_or_verdict: result["verdict"].as_str(),
                    model: usage["model"].as_str(),
                    input_tokens: usage["input_tokens"].as_i64().unwrap_or(0),
                    output_tokens: usage["output_tokens"].as_i64().unwrap_or(0),
                    latency_ms: usage["latency_ms"].as_i64().unwrap_or(0),
                    schema_retried: usage["schema_retried"].as_bool().unwrap_or(false),
                    retrieved_count,
                    success: true,
                    error_code: None,
                },
            );
            input.current_task(conn)?;
            Ok(result)
        }
        Err(err) => {
            project_hub_core::ai_observability::record_best_effort(
                conn,
                &project_hub_core::ai_observability::AiCallRecord {
                    project_id: Some(&input.project_id),
                    task_id: Some(&input.task_id),
                    call_type: "CHECK_EVIDENCE",
                    mode_or_verdict: None,
                    model: None,
                    input_tokens: 0,
                    output_tokens: 0,
                    latency_ms: 0,
                    schema_retried: false,
                    retrieved_count,
                    success: false,
                    error_code: Some(&err.code),
                },
            );
            Err(err)
        }
    }
}

/// 锁内同步索引并召回候选，放锁执行 Python 混排，再按哈希条件短锁缓存新向量并记录调用观测指标。
pub fn retrieve_context(root: &Path, service_lock: &Mutex<Service>, raw: Value) -> AppResult<Value> {
    let prepared = {
        let service = lock_service(service_lock)?;
        project_hub_core::retrieval::prepare(service.database.connection()?, raw)?
    };
    let project_id = prepared.project_id().to_owned();
    let task_id = prepared.task_id().map(str::to_owned);
    let request = project_hub_core::retrieval::worker_request(&prepared);
    let worker_res = project_hub_core::ai_worker::run_module(root, "retrieve-context", request);
    let mut service = lock_service(service_lock)?;
    match worker_res {
        Ok(raw_result) => {
            let conn = service.database.connection_mut()?;
            match project_hub_core::retrieval::finish(conn, prepared, raw_result) {
                Ok(out) => {
                    let usage = &out["usage"];
                    let hit_count = out["items"].as_array().map(|a| a.len() as i64).unwrap_or(0);
                    project_hub_core::ai_observability::record_best_effort(
                        conn,
                        &project_hub_core::ai_observability::AiCallRecord {
                            project_id: Some(&project_id),
                            task_id: task_id.as_deref(),
                            call_type: "RETRIEVE_CONTEXT",
                            mode_or_verdict: usage["mode"].as_str(),
                            model: usage["embedding_model"].as_str(),
                            input_tokens: usage["input_tokens"].as_i64().unwrap_or(0),
                            output_tokens: 0,
                            latency_ms: usage["latency_ms"].as_i64().unwrap_or(0),
                            schema_retried: false,
                            retrieved_count: hit_count,
                            success: true,
                            error_code: None,
                        },
                    );
                    Ok(out)
                }
                Err(err) => {
                    project_hub_core::ai_observability::record_best_effort(
                        conn,
                        &project_hub_core::ai_observability::AiCallRecord {
                            project_id: Some(&project_id),
                            task_id: task_id.as_deref(),
                            call_type: "RETRIEVE_CONTEXT",
                            mode_or_verdict: None,
                            model: None,
                            input_tokens: 0,
                            output_tokens: 0,
                            latency_ms: 0,
                            schema_retried: false,
                            retrieved_count: 0,
                            success: false,
                            error_code: Some(&err.code),
                        },
                    );
                    Err(err)
                }
            }
        }
        Err(err) => {
            if let Ok(conn) = service.database.connection() {
                project_hub_core::ai_observability::record_best_effort(
                    conn,
                    &project_hub_core::ai_observability::AiCallRecord {
                        project_id: Some(&project_id),
                        task_id: task_id.as_deref(),
                        call_type: "RETRIEVE_CONTEXT",
                        mode_or_verdict: None,
                        model: None,
                        input_tokens: 0,
                        output_tokens: 0,
                        latency_ms: 0,
                        schema_retried: false,
                        retrieved_count: 0,
                        success: false,
                        error_code: Some(&err.code),
                    },
                );
            }
            Err(err)
        }
    }
}

/// 分派桌面端原生交互与只读 Git 命令。
/// 原生文件/目录弹窗、系统确认框、剪贴板写入以及外部 Git 子进程全部在数据库互斥锁外执行，
/// 避免弹窗等待或外部进程期间阻塞其他 IPC 请求；运行路径用于校验导出位置。
pub fn dispatch(
    window: &tauri::WebviewWindow,
    app: &tauri::AppHandle,
    paths: &project_hub_core::paths::RuntimePaths,
    service_lock: &Mutex<Service>,
    channel: &str,
    input: &Value,
) -> AppResult<Option<Value>> {
    let value = match channel {
        "memory:session-copy" => {
            let reference = {
                let service = lock_service(service_lock)?;
                project_hub_core::memory::session_reference(
                    service.database.connection()?,
                    input.clone(),
                )?
            };
            app.clipboard()
                .write_text(reference)
                .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "transfer:export" => {
            let payload = {
                let mut service = lock_service(service_lock)?;
                service.database.connection()?;
                service.dispatch(channel, input.clone())?
            };
            let format = payload["format"].as_str().unwrap_or("JSON");
            let extension = if format == "MARKDOWN" { "md" } else { "json" };
            let title = match payload["purpose"].as_str().unwrap_or("DATA") {
                "PLAN" => "导出计划模板",
                "CLOSEOUT" => "导出结项摘要",
                "CONTEXT" => "导出上下文摘要",
                "SUMMARY" => "导出续接摘要",
                _ => "导出项目数据",
            };
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title(title)
                .set_file_name(format!(
                    "projecthub-{}.{}",
                    payload["purpose"]
                        .as_str()
                        .unwrap_or("export")
                        .to_lowercase(),
                    extension
                ))
                .add_filter(if extension == "md" { "Markdown" } else { "JSON" }, &[extension])
                .blocking_save_file();
            match chosen {
                None => json!(false),
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|e| AppError::storage(e.to_string()))?;
                    use std::io::Write;
                    paths.validate_desktop_export(&path, extension)?;
                    let content = payload["content"]
                        .as_str()
                        .ok_or_else(|| AppError::storage("导出正文损坏。"))?;
                    let mut file = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(path)
                        .map_err(|e| {
                            if e.kind() == std::io::ErrorKind::AlreadyExists {
                                AppError::new("BUSINESS_RULE", "目标文件已存在，请选择新文件名。")
                            } else {
                                e.into()
                            }
                        })?;
                    file.write_all(content.as_bytes())
                        .and_then(|_| file.sync_all())
                        .map_err(|e| {
                            AppError::storage(format!(
                                "导出写入未完成，目标可能存在部分内容；请另选新文件名重试：{e}"
                            ))
                        })?;
                    json!(true)
                }
            }
        }
        "transfer:import-pick" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Pick {
                project_id: String,
            }
            let key: Pick = c::object(input.clone())?;
            c::id(&key.project_id)?;
            {
                let mut service = lock_service(service_lock)?;
                service.database.connection()?;
                service.plan_preview = None;
            }
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("选择 ProjectHub 计划模板")
                .add_filter("计划模板", &["json", "md"])
                .blocking_pick_file();
            match chosen {
                None => Value::Null,
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|e| AppError::storage(e.to_string()))?;
                    let mut service = lock_service(service_lock)?;
                    let (preview, result) = project_hub_core::plan_exchange::pick(
                        service.database.connection()?,
                        input.clone(),
                        &path,
                    )?;
                    service.plan_preview = Some(preview);
                    result
                }
            }
        }
        "context:copy" | "context:export" => {
            let snapshot = {
                let service = lock_service(service_lock)?;
                project_hub_core::context::snapshot(
                    service.database.connection()?,
                    input.clone(),
                )?
            };
            let body = snapshot["body"]
                .as_str()
                .ok_or_else(|| AppError::storage("上下文快照正文损坏"))?;
            if channel == "context:copy" {
                app.clipboard()
                    .write_text(body)
                    .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
                Value::Null
            } else {
                let selected = app
                    .dialog()
                    .file()
                    .set_parent(window)
                    .set_title("导出已保存上下文快照")
                    .set_file_name(format!(
                        "context-{}.md",
                        snapshot["id"].as_str().unwrap_or("snapshot")
                    ))
                    .add_filter("Markdown", &["md"])
                    .blocking_save_file();
                match selected {
                    None => json!(false),
                    Some(path) => {
                        let path = path
                            .into_path()
                            .map_err(|e| AppError::storage(e.to_string()))?;
                        paths.validate_desktop_export(&path, "md")?;
                        use std::io::Write;
                        let mut file = std::fs::OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .open(path)
                            .map_err(|e| {
                                if e.kind() == std::io::ErrorKind::AlreadyExists {
                                    AppError::new(
                                        "BUSINESS_RULE",
                                        "目标文件已存在，请选择新文件名。",
                                    )
                                } else {
                                    e.into()
                                }
                            })?;
                        file.write_all(body.as_bytes())
                            .and_then(|_| file.sync_all())
                            .map_err(|e| {
                                AppError::storage(format!(
                                    "导出写入未完成，请另选新文件名重试：{e}"
                                ))
                            })?;
                        json!(true)
                    }
                }
            }
        }
        "projects:choose-directory" => {
            no_input(input)?;
            {
                let service = lock_service(service_lock)?;
                service.database.connection()?;
            }
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("选择项目目录（仅关联，不操作文件）")
                .blocking_pick_folder();
            match chosen {
                None => Value::Null,
                Some(path) => json!(path
                    .into_path()
                    .map_err(|e| AppError::storage(e.to_string()))?
                    .to_string_lossy()),
            }
        }
        "flow:fingerprint-pick" => {
            // 原生对话框是初始文件选择的唯一入口；先查询项目目录后释放锁，再弹窗选择文件。
            let directory = {
                let service = lock_service(service_lock)?;
                project_hub_core::evidence::fingerprint_directory(
                    service.database.connection()?,
                    input.clone(),
                )?
            };
            match app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("选择项目目录内的验证证据")
                .set_directory(directory)
                .blocking_pick_file()
            {
                None => Value::Null,
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|error| AppError::storage(error.to_string()))?;
                    let mut service = lock_service(service_lock)?;
                    project_hub_core::evidence::save_fingerprint(
                        service.database.connection_mut()?,
                        input.clone(),
                        &path,
                    )?
                }
            }
        }
        "flow:references-copy" => {
            let references = {
                let service = lock_service(service_lock)?;
                lifecycle::saved_references(service.database.connection()?, input.clone())?
            };
            app.clipboard()
                .write_text(references)
                .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "flow:snapshot-copy" => {
            let body = {
                let service = lock_service(service_lock)?;
                let snapshot = lifecycle::snapshot(service.database.connection()?, input.clone())?;
                snapshot["body"]
                    .as_str()
                    .ok_or_else(|| AppError::storage("快照正文损坏"))?
                    .to_owned()
            };
            app.clipboard()
                .write_text(body)
                .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "flow:snapshot-export" => {
            let (snap_id, body) = {
                let service = lock_service(service_lock)?;
                let snapshot = lifecycle::snapshot(service.database.connection()?, input.clone())?;
                let id = snapshot["id"].as_str().unwrap_or("snapshot").to_owned();
                let body = snapshot["body"]
                    .as_str()
                    .ok_or_else(|| AppError::storage("快照正文损坏"))?
                    .to_owned();
                (id, body)
            };
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("导出已保存交接快照")
                .set_file_name(format!("handoff-{snap_id}.md"))
                .add_filter("Markdown", &["md"])
                .blocking_save_file();
            match chosen {
                None => json!(false),
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|e| AppError::storage(e.to_string()))?;
                    use std::io::Write;
                    paths.validate_desktop_export(&path, "md")?;
                    let mut file = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(path)
                        .map_err(|e| {
                            if e.kind() == std::io::ErrorKind::AlreadyExists {
                                AppError::new("BUSINESS_RULE", "目标文件已存在，请选择新文件名。")
                            } else {
                                e.into()
                            }
                        })?;
                    file.write_all(body.as_bytes())
                        .and_then(|_| file.sync_all())
                        .map_err(|e| {
                            AppError::storage(format!(
                                "导出写入未完成，目标可能存在部分内容；请另选新文件名重试：{e}"
                            ))
                        })?;
                    json!(true)
                }
            }
        }
        "data:backup" | "data:restore-preview" => {
            no_input(input)?;
            {
                let mut service = lock_service(service_lock)?;
                service.database.connection()?;
                if channel == "data:restore-preview" {
                    // The page clears its old preview even when the picker is canceled.
                    service.data.discard_restore_preview()?;
                }
            }
            let title = if channel == "data:backup" {
                "选择备份保存位置（将创建独立备份目录）"
            } else {
                "选择包含 manifest.json 和 database.sqlite 的备份目录"
            };
            let selected = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title(title)
                .blocking_pick_folder();
            match selected {
                None => Value::Null,
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|e| AppError::storage(e.to_string()))?;
                    let mut guard = lock_service(service_lock)?;
                    let service = &mut *guard;
                    if channel == "data:backup" {
                        service.data.backup(&mut service.database, &path)?
                    } else {
                        service.data.prepare_restore(&mut service.database, &path)?
                    }
                }
            }
        }
        "data:restore" => {
            let data: Restore = c::object(input.clone())?;
            c::id(&data.token)?;
            if !data.confirmed {
                return Err(AppError::invalid("恢复需要明确确认"));
            }
            {
                let service = lock_service(service_lock)?;
                service.database.connection()?;
            }
            if !confirm_restore(window)? {
                Value::Null
            } else {
                let mut guard = lock_service(service_lock)?;
                let service = &mut *guard;
                service.plan_preview = None;
                service.data.restore(&mut service.database, &data.token)?
            }
        }
        "data:git" => {
            let key: ProjectKey = c::object(input.clone())?;
            c::id(&key.project_id)?;
            let directory: Option<String> = {
                let service = lock_service(service_lock)?;
                let project = c::project(service.database.connection()?, &key.project_id)?;
                project["directory"].as_str().map(str::to_owned)
            };
            project_hub_core::git::status(directory.as_deref())
        }
        "data:git-history" => {
            // 只将数据库中已关联目录交给固定 Git 查询；在锁外执行外部 git 子进程，避免卡住其他页面操作。
            let request: HistoryRequest = c::object(input.clone())?;
            c::id(&request.project_id)?;
            let directory: Option<String> = {
                let service = lock_service(service_lock)?;
                let project = c::project(service.database.connection()?, &request.project_id)?;
                project["directory"].as_str().map(str::to_owned)
            };
            let query = project_hub_core::git::HistoryQuery {
                directory,
                before: request.before,
                page_size: request.page_size,
                commit: request.commit,
            };
            project_hub_core::git::validate_query(&query).map_err(AppError::invalid)?;
            project_hub_core::git::history(query)
        }
        "data:relink" => {
            let data: Relink = c::object(input.clone())?;
            c::id(&data.project_id)?;
            c::id(&data.request_id)?;
            c::positive(data.expected_revision)?;
            if !data.confirmed_same_project
                || data.directory.is_empty()
                || data.directory.encode_utf16().count() > 1000
            {
                return Err(AppError::invalid("重新关联需要有效目录和同项目确认"));
            }
            if !std::fs::metadata(&data.directory)
                .map(|m| m.is_dir())
                .unwrap_or(false)
            {
                return Err(AppError::new("BUSINESS_RULE", "新目录不可访问。"));
            }
            let mut service = lock_service(service_lock)?;
            service.dispatch(channel, input.clone())?
        }
        _ => return Ok(None),
    };
    Ok(Some(value))
}

/// 按数据目录获取独立单实例互斥锁；仅阻止同一数据目录的并发桌面实例，不同 profile / 隔离测试库互不干扰。
#[cfg(windows)]
pub struct InstanceGuard {
    handle: *mut std::ffi::c_void,
}

#[cfg(windows)]
unsafe impl Send for InstanceGuard {}
#[cfg(windows)]
unsafe impl Sync for InstanceGuard {}

#[cfg(windows)]
impl Drop for InstanceGuard {
    fn drop(&mut self) {
        #[link(name = "kernel32")]
        extern "system" {
            fn ReleaseMutex(handle: *mut std::ffi::c_void) -> i32;
            fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
        }
        if !self.handle.is_null() {
            unsafe {
                let _ = ReleaseMutex(self.handle);
                let _ = CloseHandle(self.handle);
            }
        }
    }
}

/// 尝试获取基于数据目录的命名互斥锁；已有同目录实例时返回 Ok(None)。
#[cfg(windows)]
pub fn acquire_instance_lock(lock_key: &str) -> AppResult<Option<InstanceGuard>> {
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            attrs: *mut std::ffi::c_void,
            initial_owner: i32,
            name: *const u16,
        ) -> *mut std::ffi::c_void;
        fn GetLastError() -> u32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    const ERROR_ALREADY_EXISTS: u32 = 183;
    let wide: Vec<u16> = format!("Local\\{lock_key}")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let handle = unsafe { CreateMutexW(std::ptr::null_mut(), 1, wide.as_ptr()) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        unsafe {
            let _ = CloseHandle(handle);
        }
        return Ok(None);
    }
    Ok(Some(InstanceGuard { handle }))
}

#[cfg(not(windows))]
pub struct InstanceGuard;

#[cfg(not(windows))]
pub fn acquire_instance_lock(_lock_key: &str) -> AppResult<Option<InstanceGuard>> {
    Ok(Some(InstanceGuard))
}

/// 唤醒已运行且窗口标题匹配的同类桌面实例。
#[cfg(windows)]
pub fn focus_existing_window(title: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class_name: *const u16, window_name: *const u16) -> *mut std::ffi::c_void;
        fn ShowWindow(hwnd: *mut std::ffi::c_void, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: *mut std::ffi::c_void) -> i32;
    }
    let wide: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
    let hwnd = unsafe { FindWindowW(std::ptr::null(), wide.as_ptr()) };
    if !hwnd.is_null() {
        unsafe {
            let _ = ShowWindow(hwnd, 9); // SW_RESTORE
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(not(windows))]
pub fn focus_existing_window(_title: &str) {}

/// 提醒用户当前有未完成的本地写入或对话框，说明窗口暂不关闭的原因。
#[cfg(windows)]
pub fn show_busy_close_notice(window: &tauri::Window) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            window: *mut std::ffi::c_void,
            text: *const u16,
            title: *const u16,
            flags: u32,
        ) -> i32;
    }
    let text: Vec<u16> = "仍有保存或原生操作正在进行，为避免数据中断，请等待当前操作或关闭已打开的系统对话框后再退出。"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let title: Vec<u16> = "Project Hub 正在处理操作"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let parent = window
        .hwnd()
        .map(|h| h.0 as *mut std::ffi::c_void)
        .unwrap_or(std::ptr::null_mut());
    unsafe {
        MessageBoxW(parent, text.as_ptr(), title.as_ptr(), 0x40);
    }
}

#[cfg(not(windows))]
pub fn show_busy_close_notice(_: &tauri::Window) {}

/// 返回按 profile 区分的窗口标题：live 保持“Project Hub”，其余模式带后缀便于辨认与唤醒。
pub fn window_title(profile: &str) -> String {
    match profile {
        "live" => "Project Hub".to_owned(),
        "installed" => "Project Hub [安装版]".to_owned(),
        "dev" => "Project Hub [开发]".to_owned(),
        "candidate" => "Project Hub [候选]".to_owned(),
        _ => "Project Hub [测试]".to_owned(),
    }
}

#[cfg(windows)]
fn confirm_restore(window: &tauri::WebviewWindow) -> AppResult<bool> {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            window: *mut std::ffi::c_void,
            text: *const u16,
            title: *const u16,
            flags: u32,
        ) -> i32;
    }
    let text:Vec<u16>="将替换全部管理器业务数据，不是合并。\n会先保存当前数据恢复点；项目源码不会改变。\n请确认已查看备份来源和时间。\n选择“确定”替换管理器数据；默认选项是“取消”。".encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "确认恢复备份".encode_utf16().chain(Some(0)).collect();
    let parent = window
        .hwnd()
        .map_err(|e| AppError::storage(e.to_string()))?;
    let response = unsafe {
        MessageBoxW(
            parent.0 as *mut std::ffi::c_void,
            text.as_ptr(),
            title.as_ptr(),
            0x1 | 0x30 | 0x100,
        )
    };
    if response == 0 {
        return Err(AppError::storage("无法显示恢复确认窗口"));
    }
    Ok(response == 1)
}
#[cfg(not(windows))]
fn confirm_restore(_: &tauri::WebviewWindow) -> AppResult<bool> {
    Err(AppError::storage("首轮仅支持 Windows"))
}
