#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod eval_bridge;

use project_hub_core::{
    database::Database,
    error::{AppError, AppResult},
    paths::RuntimePaths,
    service::Service,
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

struct Backend {
    service: Mutex<Service>,
    ai_slot: Mutex<()>,
    active: AtomicUsize,
    paths: RuntimePaths,
    _instance_guard: desktop::InstanceGuard,
}
struct Active<'a>(&'a AtomicUsize);
impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn trusted(url: &tauri::Url) -> bool {
    let asset = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"));
    let development = tauri::is_dev()
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(1420);
    (asset || development) && ["/", "/index.html"].contains(&url.path()) && url.query().is_none()
}
fn wire(result: AppResult<Value>) -> Value {
    match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(error) => json!({"ok":false,"error":error}),
    }
}
#[tauri::command]
async fn project_hub_invoke(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    channel: String,
    input: Option<Value>,
) -> Value {
    if window.label() != "main" || !window.url().map(|u| trusted(&u)).unwrap_or(false) {
        return wire(Err(AppError::invalid("不允许的调用来源")));
    }
    let state = app.state::<Backend>();
    state.active.fetch_add(1, Ordering::SeqCst);
    let handle = app.clone();
    let work=tauri::async_runtime::spawn_blocking(move || {
        let state=handle.state::<Backend>();let _active=Active(&state.active);
        let input=input.unwrap_or(Value::Null);
        if channel=="system:status" {
            if !input.is_null() {return Err(AppError::invalid("此命令不接受参数"));}
            let service=state.service.lock().map_err(|_|AppError::storage("数据库连接状态异常，请退出后重试"))?;
            let version:String=service.database.connection()?.query_row("SELECT sqlite_version()",[],|r|r.get(0))?;
            let schema:i64=service.database.connection()?.pragma_query_value(None,"user_version",|r|r.get(0))?;
            return Ok(json!({"appVersion":handle.package_info().version.to_string(),"runtime":"tauri","runtimeVersion":tauri::VERSION,"webviewVersion":tauri::webview_version().ok(),"sqliteVersion":version,"schemaVersion":schema,"databasePath":service.database.file.to_string_lossy(),"packaged":!tauri::is_dev()}));
        }
        if channel == "system:eval-report" {
            return crate::eval_bridge::get_eval_report(&state.paths.root).map_err(|e| AppError::storage(e));
        }
        if channel == "flow:ai-check" {
            // 单独限制模型并发，不占用业务 Service 锁等待子进程。
            let _slot = state.ai_slot.try_lock().map_err(|_| AppError::new("AI_BUSY", "已有 AI 核对正在进行，请稍后再试；仍可正常保存。"))?;
            return desktop::check_evidence(&state.paths.root, &state.service, input);
        }
        if channel == "context:retrieve" {
            let _slot = state.ai_slot.try_lock().map_err(|_| AppError::new("AI_BUSY", "已有 AI 检索正在进行，请稍后再试。"))?;
            return desktop::retrieve_context(&state.paths.root, &state.service, input);
        }
        if let Some(value)=desktop::dispatch(&window,&handle,&state.paths,&state.service,&channel,&input)? {return Ok(value);}
        let mut service=state.service.lock().map_err(|_|AppError::storage("数据库连接状态异常，请退出后重试"))?;
        service.dispatch(&channel,input)
    }).await;
    match work {
        Ok(result) => wire(result),
        Err(_) => wire(Err(AppError::storage(
            "本地服务异常，数据未被重置，请退出后重试",
        ))),
    }
}
fn main() {
    if let Err(error) = run() {
        eprintln!("Project Hub Tauri 启动失败；数据未被重置：{error}");
        let test_mode = std::env::args().any(|x| x == "--profile=test")
            || std::env::args()
                .collect::<Vec<_>>()
                .windows(2)
                .any(|x| x[0] == "--profile" && x[1] == "test");
        if !test_mode {
            show_startup_error(&error.to_string());
        }
        std::process::exit(1);
    }
}
/// 启动桌面与单实例窗口；安装构建仅在没有参数时选择用户安装库。
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let paths = RuntimePaths::for_desktop(std::env::args().skip(1))?;
    let title = desktop::window_title(if paths.installed { "installed" } else { &paths.profile });
    // 按数据目录（根路径 + profile）隔离单实例锁，避免正式版挡住开发、候选或隔离测试实例。
    let Some(instance_guard) = desktop::acquire_instance_lock(&paths.instance_lock_key())? else {
        desktop::focus_existing_window(&title);
        return Ok(());
    };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![project_hub_invoke])
        .setup(move |app| {
            paths.prepare()?;
            let database = Database::open(&paths.database_path())?;
            app.manage(Backend {
                service: Mutex::new(Service::new(database)),
                ai_slot: Mutex::new(()),
                active: AtomicUsize::new(0),
                paths: paths.clone(),
                _instance_guard: instance_guard,
            });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(&title)
                .inner_size(1280.0, 900.0)
                .min_inner_size(760.0, 620.0)
                .data_directory(paths.cache_dir.clone())
                .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
                .on_navigation(trusted)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<Backend>().active.load(Ordering::SeqCst) > 0 {
                    api.prevent_close();
                    desktop::show_busy_close_notice(window);
                }
            }
        })
        .build(tauri::generate_context!())?;
    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { api, .. } => {
            if app.state::<Backend>().active.load(Ordering::SeqCst) > 0 {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => {
            // Remove any unconfirmed restore preview before the process exits.
            if let Ok(mut service) = app.state::<Backend>().service.lock() {
                if let Err(error) = service.data.discard_restore_preview() {
                    eprintln!("恢复预览清理失败：{error}");
                }
            }
            // 正常退出时回收本应用的常驻 AI 子进程，立即释放本地模型内存。
            project_hub_core::ai_worker::shutdown();
        }
        _ => {}
    });
    Ok(())
}
#[cfg(windows)]
fn show_startup_error(message: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            window: *mut std::ffi::c_void,
            text: *const u16,
            title: *const u16,
            flags: u32,
        ) -> i32;
    }
    let text: Vec<u16> =
        format!("数据未被重置，已停止启动。\n请保留数据库及 restore-work 恢复点。\n{message}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
    let title: Vec<u16> = "Project Hub Tauri 无法启动"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), 0x10);
    }
}
#[cfg(not(windows))]
fn show_startup_error(_: &str) {}
