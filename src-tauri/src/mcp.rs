//! 仅在本机 stdio 上运行的 MCP 工具服务。每次调用单独打开数据库，避免空闲会话占住恢复独占锁。
use crate::{cli, database::Database, error::AppError, paths::RuntimePaths, service::Service};
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};

const PROTOCOL_VERSION: &str = "2025-06-18";
const MAX_FRAME_BYTES: u64 = 1024 * 1024;

/// MCP 服务状态：初始化后开放有限工具，写入需要启动时显式开启。
pub struct Server {
    paths: RuntimePaths,
    allow_write: bool,
    initialized: bool,
    ready: bool,
}

impl Server {
    /// 创建绑定到明确项目根和 profile 的服务；不会在创建时打开数据库。
    pub fn new(paths: RuntimePaths, allow_write: bool) -> Self {
        Self {
            paths,
            allow_write,
            initialized: false,
            ready: false,
        }
    }

    /// 处理一条 JSON-RPC 消息；通知不返回任何内容，业务异常转换为 MCP 工具错误。
    pub fn handle(&mut self, message: &Value) -> Option<Value> {
        let id = message.get("id").cloned();
        let Some(object) = message.as_object() else {
            return Some(rpc_error(Value::Null, -32600, "消息必须为 JSON 对象"));
        };
        let Some(method) = object.get("method").and_then(Value::as_str) else {
            return if let Some(id) = id {
                Some(rpc_error(id, -32600, "缺少 method"))
            } else {
                None
            };
        };
        if object.get("jsonrpc") != Some(&json!("2.0")) {
            return Some(rpc_error(
                id.unwrap_or(Value::Null),
                -32600,
                "jsonrpc 必须为 2.0",
            ));
        }
        if let Some(ref value) = id {
            if !value.is_string() && !value.is_number() {
                return Some(rpc_error(Value::Null, -32600, "id 必须为字符串或数字"));
            }
        }
        if id.is_none() {
            if method == "notifications/initialized" && self.initialized {
                self.ready = true;
            }
            return None;
        }
        let id = id.expect("checked above");
        let params = message.get("params").unwrap_or(&Value::Null);
        let result = match method {
            "initialize" => {
                if self.initialized || !params.get("protocolVersion").is_some_and(Value::is_string)
                {
                    return Some(rpc_error(id, -32602, "初始化参数无效或重复初始化"));
                }
                self.initialized = true;
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name":"projecthub-mcp", "version":env!("CARGO_PKG_VERSION")},
                    "instructions": "仅操作显式配置的 ProjectHub 本地数据。人工验收和整库恢复不对 AI 开放。写入需启动时传入 --allow-write，并由宿主确认工具调用。"
                })
            }
            "ping" => json!({}),
            "tools/list" if self.ready => json!({"tools": self.tools()}),
            "tools/call" if self.ready => {
                let Some(name) = params.get("name").and_then(Value::as_str) else {
                    return Some(rpc_error(id, -32602, "缺少工具名称"));
                };
                let Some(channel) = tool_channel(name, self.allow_write) else {
                    return Some(rpc_error(id, -32602, "工具不存在或未获写入授权"));
                };
                let input = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                if !input.is_object() {
                    return Some(rpc_error(id, -32602, "工具参数必须是 JSON 对象"));
                }
                let allowed: &[&str] = match name {
                    "projects_list" => &[],
                    "history_pending_acceptance" => &["project_id", "page", "page_size"],
                    "projects_detail" | "memory_detail" | "context_draft" | "decisions_list" => {
                        &["project_id"]
                    }
                    "flow_detail" | "flow_draft" => &["project_id", "task_id"],
                    "flow_record" => &[
                        "project_id",
                        "task_id",
                        "request_id",
                        "expected_revision",
                        "execution_id",
                        "execution",
                        "verification",
                    ],
                    _ => &[],
                };
                if !input
                    .as_object()
                    .is_some_and(|map| map.keys().all(|key| allowed.contains(&key.as_str())))
                {
                    return Some(rpc_error(id, -32602, "工具参数包含未声明字段"));
                }
                if !matches!(name, "projects_list" | "history_pending_acceptance") {
                    let required = if name == "flow_detail" || name == "flow_draft" {
                        &["project_id", "task_id"][..]
                    } else if name == "flow_record" {
                        &["project_id", "task_id", "request_id", "expected_revision"][..]
                    } else {
                        &["project_id"][..]
                    };
                    if !input
                        .as_object()
                        .is_some_and(|map| required.iter().all(|key| map.contains_key(*key)))
                    {
                        return Some(rpc_error(id, -32602, "缺少工具必填参数"));
                    }
                }
                let input = if name == "projects_list" {
                    Value::Null
                } else {
                    input
                };
                let output = self.execute(channel, input);
                let (text, is_error) = match output {
                    Ok(value) => (value.to_string(), false),
                    Err(error) => (
                        json!({"code": error.code, "message": error.message}).to_string(),
                        true,
                    ),
                };
                json!({"content": [{"type": "text", "text": text}], "isError": is_error})
            }
            "tools/list" | "tools/call" => {
                return Some(rpc_error(id, -32000, "请先完成 MCP 初始化"))
            }
            _ => return Some(rpc_error(id, -32601, "未知方法")),
        };
        Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    /// 仅在工具调用期间占用数据库；所有调用再次经过 CLI 的拒绝验收/恢复策略。
    fn execute(&self, channel: &str, input: Value) -> Result<Value, AppError> {
        cli::enforce_policy(channel, &input)?;
        self.paths.check_existing_data_dir()?;
        let database =
            Database::open_current(&self.paths.database_path(), channel == "flow:record")?;
        let mut service = Service::new(database);
        cli::execute_on_service(&mut service, channel, input)
    }

    /// 生成有明确参数与只读提示的 MCP 工具列表；默认不暴露任何写入工具。
    fn tools(&self) -> Vec<Value> {
        let mut tools = vec![
            tool(
                "projects_list",
                "查询项目列表与当前主线",
                json!({}),
                &[],
                true,
            ),
            tool(
                "projects_detail",
                "查询项目阶段、任务和修订号",
                json!({"project_id": id_schema()}),
                &["project_id"],
                true,
            ),
            tool(
                "flow_detail",
                "查询任务交接、执行及验证证据",
                key_schema(),
                &["project_id", "task_id"],
                true,
            ),
            tool(
                "flow_draft",
                "生成可供人工检查的任务交接草稿",
                key_schema(),
                &["project_id", "task_id"],
                true,
            ),
            tool(
                "memory_detail",
                "查询项目记忆和待解决问题",
                json!({"project_id": id_schema()}),
                &["project_id"],
                true,
            ),
            tool(
                "context_draft",
                "生成项目上下文恢复草稿",
                json!({"project_id": id_schema()}),
                &["project_id"],
                true,
            ),
            tool(
                "decisions_list",
                "查询项目技术决策",
                json!({"project_id": id_schema()}),
                &["project_id"],
                true,
            ),
            tool(
                "history_pending_acceptance",
                "查询待本人验收的任务；查询不代表验收",
                json!({"project_id":id_schema(), "page":{"type":"integer","minimum":1}, "page_size":{"type":"integer","minimum":1,"maximum":100}}),
                &[],
                true,
            ),
        ];
        if self.allow_write {
            tools.push(tool("flow_record", "登记执行或验证证据；绝不提交人工验收。需原请求 ID 和预期修订号", json!({
                "project_id": id_schema(), "task_id": id_schema(), "request_id": id_schema(),
                "expected_revision": {"type":"integer", "minimum":1},
                "execution_id": {"type":["string","null"]},
                "execution": {"type":["object","null"], "properties": {
                    "actor":{"type":"string"}, "outcome":{"type":"string","enum":["SUCCESS","FAILED","INTERRUPTED"]},
                    "summary":{"type":"string"}, "state":{"type":"string"}, "snapshot_id":{"type":["string","null"],"format":"uuid"}
                }, "required":["actor","outcome","summary","state"], "additionalProperties":false,
                "description":"实际执行记录；必须填写真实结果"},
                "verification": {"type":["object","null"], "properties": {
                    "method":{"type":"string","enum":["TEST","BUILD","MANUAL"]}, "scope":{"type":"string"},
                    "command":{"type":"string"}, "state":{"type":"string"}, "passed":{"type":"boolean"},
                    "covers_scope":{"type":"boolean"}, "notes":{"type":"string"}, "references":{"type":"string"},
                    "resolves":{"type":"array","items":id_schema()}
                }, "required":["method","scope","state","passed","notes"], "additionalProperties":false,
                "description":"实际验证证据；不得捏造测试结果"}
            }), &["project_id", "task_id", "request_id", "expected_revision"], false));
        }
        tools
    }
}

/// UUID 参数说明；实际合法性和跨表权限由业务层继续校验。
fn id_schema() -> Value {
    json!({"type":"string", "format":"uuid"})
}

/// 任务主键对应的 MCP JSON Schema 属性。
fn key_schema() -> Value {
    json!({"project_id": id_schema(), "task_id": id_schema()})
}

/// 构造工具定义与只读注解，禁止 MCP 客户端误认为无副作用的写入工具。
fn tool(
    name: &str,
    description: &str,
    properties: Value,
    required: &[&str],
    read_only: bool,
) -> Value {
    json!({"name": name, "description": description,
        "inputSchema": {"type":"object", "properties":properties, "required":required, "additionalProperties":false},
        "annotations": {"readOnlyHint":read_only, "destructiveHint":false}})
}

/// 静态映射受限工具到已有业务频道，绝不允许调用方传任意 channel。
fn tool_channel(name: &str, allow_write: bool) -> Option<&'static str> {
    match name {
        "projects_list" => Some("projects:list"),
        "projects_detail" => Some("projects:detail"),
        "flow_detail" => Some("flow:detail"),
        "flow_draft" => Some("flow:draft"),
        "memory_detail" => Some("memory:detail"),
        "context_draft" => Some("context:draft"),
        "decisions_list" => Some("decisions:list"),
        "history_pending_acceptance" => Some("history:pending-acceptance"),
        "flow_record" if allow_write => Some("flow:record"),
        _ => None,
    }
}

/// 创建协议错误，与可供模型自我修正的业务工具错误区分。
fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "error":{"code":code, "message":message}})
}

/// 从 stdin 逐行读入 UTF-8 JSON-RPC 消息，stdout 仅写协议响应，日志和解析错误不污染传输。
pub fn serve<R: BufRead, W: Write>(
    server: &mut Server,
    reader: &mut R,
    writer: &mut W,
) -> io::Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = (&mut *reader)
            .take(MAX_FRAME_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            return Ok(());
        }
        if read as u64 > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "MCP 消息超过 1 MiB",
            ));
        }
        let reply = match serde_json::from_slice::<Value>(&line) {
            Ok(message) => server.handle(&message),
            Err(_) => Some(rpc_error(Value::Null, -32700, "JSON 解析失败")),
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut *writer, &reply)?;
            writer.write_all(b"\n")?;
            writer.flush()?;
        }
    }
}
