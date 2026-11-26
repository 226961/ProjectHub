use project_hub_core::{
    common as c,
    error::{AppError, AppResult},
    lifecycle,
    service::Service,
};
use serde::Deserialize;
use serde_json::{json, Value};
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
fn default_history_page_size() -> usize { 50 }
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

// All functions run on spawn_blocking under the one service lock. Renderer never
// gets native filesystem/clipboard/plugin permissions or arbitrary command access.
pub fn dispatch(
    window: &tauri::WebviewWindow,
    app: &tauri::AppHandle,
    root: &std::path::Path,
    service: &mut Service,
    channel: &str,
    input: &Value,
) -> AppResult<Option<Value>> {
    service.database.connection()?;
    let value = match channel {
        "memory:session-copy" => {
            let reference = project_hub_core::memory::session_reference(service.database.connection()?, input.clone())?;
            app.clipboard().write_text(reference).map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "transfer:export" => {
            let payload=service.dispatch(channel,input.clone())?;
            let format=payload["format"].as_str().unwrap_or("JSON");
            let extension=if format=="MARKDOWN" {"md"} else {"json"};
            let title=match payload["purpose"].as_str().unwrap_or("DATA") {"PLAN"=>"导出计划模板","CLOSEOUT"=>"导出结项摘要","CONTEXT"=>"导出上下文摘要","SUMMARY"=>"导出续接摘要",_=>"导出项目数据"};
            let chosen=app.dialog().file().set_parent(window).set_title(title).set_file_name(format!("projecthub-{}.{}",payload["purpose"].as_str().unwrap_or("export").to_lowercase(),extension)).add_filter(if extension=="md" {"Markdown"} else {"JSON"}, &[extension]).blocking_save_file();
            match chosen {
                None=>json!(false),
                Some(path)=>{
                    let path=path.into_path().map_err(|e|AppError::storage(e.to_string()))?;
                    use std::io::Write;
                    project_hub_core::paths::validate_export_format(root,&path,extension)?;
                    let content=payload["content"].as_str().ok_or_else(||AppError::storage("导出正文损坏。"))?;
                    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| if e.kind()==std::io::ErrorKind::AlreadyExists {AppError::new("BUSINESS_RULE","目标文件已存在，请选择新文件名。") }else{e.into()})?;
                    file.write_all(content.as_bytes()).and_then(|_|file.sync_all()).map_err(|e|AppError::storage(format!("导出写入未完成，目标可能存在部分内容；请另选新文件名重试：{e}")))?;
                    json!(true)
                }
            }
        }
        "transfer:import-pick" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Pick { project_id:String }
            let key:Pick=c::object(input.clone())?;c::id(&key.project_id)?;
            service.plan_preview=None;
            let chosen=app.dialog().file().set_parent(window).set_title("选择 ProjectHub 计划模板").add_filter("计划模板", &["json","md"]).blocking_pick_file();
            match chosen {
                None=>Value::Null,
                Some(path)=>{let path=path.into_path().map_err(|e|AppError::storage(e.to_string()))?;let (preview,result)=project_hub_core::plan_exchange::pick(service.database.connection()?,input.clone(),&path)?;service.plan_preview=Some(preview);result}
            }
        }
        "context:copy" | "context:export" => {
            let snapshot = project_hub_core::context::snapshot(service.database.connection()?, input.clone())?;
            let body = snapshot["body"].as_str().ok_or_else(|| AppError::storage("上下文快照正文损坏"))?;
            if channel == "context:copy" {
                app.clipboard().write_text(body).map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
                Value::Null
            } else {
                let selected = app.dialog().file().set_parent(window).set_title("导出已保存上下文快照")
                    .set_file_name(format!("context-{}.md", snapshot["id"].as_str().unwrap_or("snapshot")))
                    .add_filter("Markdown", &["md"]).blocking_save_file();
                match selected {
                    None => json!(false),
                    Some(path) => {
                        let path = path.into_path().map_err(|e| AppError::storage(e.to_string()))?;
                        project_hub_core::paths::validate_export(root, &path)?;
                        use std::io::Write;
                        let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| if e.kind()==std::io::ErrorKind::AlreadyExists {AppError::new("BUSINESS_RULE","目标文件已存在，请选择新文件名。") }else{e.into()})?;
                        file.write_all(body.as_bytes()).and_then(|_|file.sync_all()).map_err(|e|AppError::storage(format!("导出写入未完成，请另选新文件名重试：{e}")))?;
                        json!(true)
                    }
                }
            }
        }
        "projects:choose-directory" => {
            no_input(input)?;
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
            // 原生对话框是初始文件选择的唯一入口；渲染层不能指定任意文件路径。
            let directory = project_hub_core::evidence::fingerprint_directory(service.database.connection()?, input.clone())?;
            match app.dialog().file().set_parent(window).set_title("选择项目目录内的验证证据").set_directory(directory).blocking_pick_file() {
                None => Value::Null,
                Some(path) => {
                    let path=path.into_path().map_err(|error|AppError::storage(error.to_string()))?;
                    project_hub_core::evidence::save_fingerprint(service.database.connection_mut()?,input.clone(),&path)?
                }
            }
        }
        "flow:references-copy" => {
            let references = lifecycle::saved_references(service.database.connection()?, input.clone())?;
            app.clipboard()
                .write_text(references)
                .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "flow:snapshot-copy" => {
            let snapshot = lifecycle::snapshot(service.database.connection()?, input.clone())?;
            app.clipboard()
                .write_text(
                    snapshot["body"]
                        .as_str()
                        .ok_or_else(|| AppError::storage("快照正文损坏"))?,
                )
                .map_err(|e| AppError::storage(format!("剪贴板写入失败：{e}")))?;
            Value::Null
        }
        "flow:snapshot-export" => {
            let snapshot = lifecycle::snapshot(service.database.connection()?, input.clone())?;
            let chosen = app
                .dialog()
                .file()
                .set_parent(window)
                .set_title("导出已保存交接快照")
                .set_file_name(format!(
                    "handoff-{}.md",
                    snapshot["id"].as_str().unwrap_or("snapshot")
                ))
                .add_filter("Markdown", &["md"])
                .blocking_save_file();
            match chosen {
                None => json!(false),
                Some(path) => {
                    let path = path
                        .into_path()
                        .map_err(|e| AppError::storage(e.to_string()))?;
                    project_hub_core::paths::validate_export(root, &path)?;
                    std::fs::write(
                        path,
                        snapshot["body"]
                            .as_str()
                            .ok_or_else(|| AppError::storage("快照正文损坏"))?,
                    )?;
                    json!(true)
                }
            }
        }
        "data:backup" | "data:restore-preview" => {
            no_input(input)?;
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
            if !confirm_restore(window)? {
                Value::Null
            } else {
                service.plan_preview=None;
                service.data.restore(&mut service.database, &data.token)?
            }
        }
        "data:git" => {
            let key: ProjectKey = c::object(input.clone())?;
            c::id(&key.project_id)?;
            let project = c::project(service.database.connection()?, &key.project_id)?;
            project_hub_core::git::status(project["directory"].as_str())
        }
        "data:git-history" => {
            // 只将数据库中已关联目录交给固定 Git 查询；前端不能传入任意目录或参数。
            let request: HistoryRequest = c::object(input.clone())?;
            c::id(&request.project_id)?;
            let project = c::project(service.database.connection()?, &request.project_id)?;
            let query = project_hub_core::git::HistoryQuery {
                directory: project["directory"].as_str().map(str::to_owned),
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
            // Use the current service connection, never one captured before filesystem I/O.
            service.dispatch(channel, input.clone())?
        }
        _ => return Ok(None),
    };
    Ok(Some(value))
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
