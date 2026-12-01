use crate::{
    database::{Database, SCHEMA_VERSION},
    error::{AppError, AppResult},
    paths::RuntimePaths,
    service::Service,
};
use serde_json::{json, Value};

/// CLI 禁止执行的受限频道：人工验收、恢复备份以及依赖桌面弹窗/剪贴板的命令均不开放。
const BLOCKED_CHANNELS: &[&str] = &[
    "context:retrieve",
    "projects:choose-directory",
    "flow:fingerprint-pick",
    "flow:references-copy",
    "flow:snapshot-copy",
    "flow:snapshot-export",
    "memory:session-copy",
    "context:copy",
    "context:export",
    "transfer:export",
    "transfer:import-pick",
    "data:backup",
    "data:restore-preview",
    "data:restore",
];

/// 本地受控 CLI 调用参数。
#[derive(Debug)]
pub struct CliCommand {
    pub root: std::path::PathBuf,
    pub profile: String,
    pub test_data_dir: Option<std::path::PathBuf>,
    pub channel: String,
    pub input: Value,
}

/// 校验 CLI 请求的权限边界：封禁桌面交互、整库恢复和任何形式的人工验收提交。
pub fn enforce_policy(channel: &str, input: &Value) -> AppResult<()> {
    if BLOCKED_CHANNELS.contains(&channel) {
        return Err(AppError::new(
            "FORBIDDEN_CLI",
            format!("CLI 模式禁止调用受限或桌面交互命令：{channel}"),
        ));
    }
    if channel == "flow:record"
        && input
            .get("acceptance")
            .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::new(
            "FORBIDDEN_CLI",
            "CLI 模式禁止提交人工验收决定，请由本人在客户端确认验收。",
        ));
    }
    // 先于业务路由阻止用任务状态接口冒充真人验收；后端自身仍保留完成态门禁。
    if channel == "projects:task-transition"
        && input.get("status") == Some(&json!("ACCEPTED"))
    {
        return Err(AppError::new(
            "FORBIDDEN_CLI",
            "CLI 模式禁止提交人工验收决定，请由本人在客户端确认验收。",
        ));
    }
    Ok(())
}

/// 解析 CLI 子命令参数：`<--projecthub-root DIR> [--profile live|dev|candidate|test] [--test-data-dir DIR] <channel> [json-input]`。
pub fn parse_args(args: impl IntoIterator<Item = String>) -> AppResult<CliCommand> {
    let mut args = args.into_iter();
    let mut root = None;
    let mut profile = None;
    let mut test_data_dir = None;
    let mut input_raw = None;
    let mut positional = Vec::new();
    while let Some(arg) = args.next() {
        if let Some((key, inline)) = arg.split_once('=') {
            match key {
                "--projecthub-root" => set_once(&mut root, inline.to_owned())?,
                "--profile" => set_once(&mut profile, inline.to_owned())?,
                "--test-data-dir" => set_once(&mut test_data_dir, inline.to_owned())?,
                "--input" => set_once(&mut input_raw, inline.to_owned())?,
                _ => return Err(AppError::invalid(format!("不支持的 CLI 参数：{key}"))),
            }
            continue;
        }
        match arg.as_str() {
            "--projecthub-root" => set_once(&mut root, next_val(&mut args, "--projecthub-root")?)?,
            "--profile" => set_once(&mut profile, next_val(&mut args, "--profile")?)?,
            "--test-data-dir" => {
                set_once(&mut test_data_dir, next_val(&mut args, "--test-data-dir")?)?
            }
            "--input" => set_once(&mut input_raw, next_val(&mut args, "--input")?)?,
            other if other.starts_with("--") => {
                return Err(AppError::invalid(format!("不支持的 CLI 参数：{other}")));
            }
            other => positional.push(other.to_owned()),
        }
    }
    let root = root
        .map(std::path::PathBuf::from)
        .ok_or_else(|| AppError::invalid("CLI 调用缺少 --projecthub-root"))?;
    let profile = profile.unwrap_or_else(|| "live".to_owned());
    let channel = positional
        .first()
        .cloned()
        .ok_or_else(|| AppError::invalid("CLI 调用缺少目标 channel"))?;
    if positional.len() > 2 || (positional.len() == 2 && input_raw.is_some()) {
        return Err(AppError::invalid("CLI 调用参数过多"));
    }
    let raw = input_raw.or_else(|| positional.get(1).cloned());
    let input = match raw {
        None => Value::Null,
        Some(text) if text == "-" => {
            use std::io::Read;
            let mut buf = String::new();
            std::io::stdin().read_to_string(&mut buf)?;
            if buf.trim().is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&buf)?
            }
        }
        Some(text) => serde_json::from_str(&text)?,
    };
    Ok(CliCommand {
        root,
        profile,
        test_data_dir: test_data_dir.map(std::path::PathBuf::from),
        channel,
        input,
    })
}

fn set_once(slot: &mut Option<String>, value: String) -> AppResult<()> {
    if slot.is_some() {
        return Err(AppError::invalid("CLI 参数重复"));
    }
    *slot = Some(value);
    Ok(())
}

fn next_val(args: &mut impl Iterator<Item = String>, key: &str) -> AppResult<String> {
    args.next()
        .ok_or_else(|| AppError::invalid(format!("CLI 参数缺少值：{key}")))
}

/// 在给定隔离目录下按受控策略执行单次业务查询或写入，返回标准 `{ok, value|error}` JSON。
pub fn execute(command: CliCommand) -> AppResult<Value> {
    enforce_policy(&command.channel, &command.input)?;
    let paths = RuntimePaths::resolve(
        &command.root,
        &command.profile,
        command.test_data_dir.as_deref(),
    )?;
    let database = if command.channel == "system:snapshot" {
        // 升级脚本需要备份原版本；仅取一致性快照，禁止打开源库时顺带迁移或恢复。
        paths.check_existing_data_dir()?;
        Database::open_for_snapshot(&paths.database_path())?
    } else if command.profile == "live" {
        // 正式库的建库、迁移和中断恢复必须由对应桌面端处理；CLI 只连接现有当前版本库。
        paths.check_existing_data_dir()?;
        Database::open_current(&paths.database_path(), true)?
    } else {
        paths.prepare()?;
        Database::open(&paths.database_path())?
    };
    let mut service = Service::new(database);
    execute_on_service(&mut service, &command.channel, command.input)
}

/// 在已打开的 Service 上执行受控 CLI 命令，供单测和二进制共用。
pub fn execute_on_service(service: &mut Service, channel: &str, input: Value) -> AppResult<Value> {
    enforce_policy(channel, &input)?;
    match channel {
        "system:status" => {
            if !input.is_null() {
                return Err(AppError::invalid("此命令不接受参数"));
            }
            let conn = service.database.connection()?;
            let sqlite_version: String =
                conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
            let schema: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
            Ok(json!({
                "appVersion": env!("CARGO_PKG_VERSION"),
                "runtime": "cli",
                "sqliteVersion": sqlite_version,
                "schemaVersion": schema,
                "expectedSchemaVersion": SCHEMA_VERSION,
                "databasePath": service.database.file.to_string_lossy(),
            }))
        }
        "system:snapshot" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct SnapshotTarget {
                target: String,
            }
            let req: SnapshotTarget = crate::common::object(input)?;
            let target = std::path::PathBuf::from(&req.target);
            if !target.is_absolute() {
                return Err(AppError::invalid("快照目标路径必须为绝对路径"));
            }
            service.database.snapshot(&target)?;
            Ok(json!({ "target": target.to_string_lossy() }))
        }
        "data:git" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Key {
                project_id: String,
            }
            let key: Key = crate::common::object(input)?;
            crate::common::id(&key.project_id)?;
            let project = crate::common::project(service.database.connection()?, &key.project_id)?;
            Ok(crate::git::status(project["directory"].as_str()))
        }
        "data:git-history" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct HistoryRequest {
                project_id: String,
                #[serde(default)]
                before: Option<String>,
                #[serde(default = "default_page_size")]
                page_size: usize,
                #[serde(default)]
                commit: Option<String>,
            }
            fn default_page_size() -> usize {
                50
            }
            let req: HistoryRequest = crate::common::object(input)?;
            crate::common::id(&req.project_id)?;
            let project = crate::common::project(service.database.connection()?, &req.project_id)?;
            let query = crate::git::HistoryQuery {
                directory: project["directory"].as_str().map(str::to_owned),
                before: req.before,
                page_size: req.page_size,
                commit: req.commit,
            };
            crate::git::validate_query(&query).map_err(AppError::invalid)?;
            Ok(crate::git::history(query))
        }
        "data:relink" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct RelinkCheck {
                directory: String,
                confirmed_same_project: bool,
                #[allow(dead_code)]
                project_id: String,
                #[allow(dead_code)]
                request_id: String,
                #[allow(dead_code)]
                #[serde(deserialize_with = "crate::common::integer")]
                expected_revision: i64,
            }
            let check: RelinkCheck = crate::common::object(input.clone())?;
            if !check.confirmed_same_project
                || !std::fs::metadata(&check.directory)
                    .map(|m| m.is_dir())
                    .unwrap_or(false)
            {
                return Err(AppError::new("BUSINESS_RULE", "新目录不可访问或未确认同一项目。"));
            }
            service.dispatch(channel, input)
        }
        _ => service.dispatch(channel, input),
    }
}

/// 统一把 CLI 结果包装为 `{ok, value|error}` JSON，与桌面 IPC 返回结构保持一致。
pub fn wire(result: AppResult<Value>) -> Value {
    match result {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}
