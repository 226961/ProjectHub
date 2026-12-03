use project_hub_core::{
    common::new_id, database::{acquire_db_lock, Database, LockMode}, mcp::Server, paths::RuntimePaths, service::Service,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};
use tempfile::TempDir;
use std::time::Duration;

/// 为 MCP 协议测试创建带独立 test profile 的合成仓库和数据库目录。
fn fixture() -> (TempDir, RuntimePaths) {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&base).unwrap();
    let dir = tempfile::tempdir_in(base).unwrap();
    fs::write(dir.path().join("package.json"), r#"{"name":"project-hub"}"#).unwrap();
    let data = dir.path().join("artifacts/tmp/tauri/mcp-data");
    let paths = RuntimePaths::resolve(dir.path(), "test", Some(&data)).unwrap();
    (dir, paths)
}

/// 按 MCP 规定初始化，并发送不需响应的 initialized 通知。
fn initialize(server: &mut Server) {
    let result = server.handle(&json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
        "protocolVersion":"2025-06-18", "capabilities":{}, "clientInfo":{"name":"test","version":"1"}
    }})).unwrap();
    assert_eq!(result["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(
        server.handle(&json!({"jsonrpc":"2.0", "method":"notifications/initialized"})),
        None
    );
}

/// 构造工具请求并返回协议响应。
fn call(server: &mut Server, id: u32, name: &str, arguments: Value) -> Value {
    server.handle(&json!({"jsonrpc":"2.0", "id":id, "method":"tools/call", "params":{"name":name,"arguments":arguments}})).unwrap()
}

#[test]
fn read_only_server_lists_only_safe_tools_and_requires_initialized_notification() {
    let (_dir, paths) = fixture();
    let file = paths.database_path();
    let mut server = Server::new(paths, false);
    let early = server
        .handle(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
        .unwrap();
    assert_eq!(early["error"]["code"], -32000);
    initialize(&mut server);
    let tools = server
        .handle(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .unwrap();
    let names: Vec<_> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"projects_list"));
    assert!(!names.contains(&"flow_record"));
    let missing = call(&mut server, 3, "projects_list", json!({}));
    assert_eq!(missing["result"]["isError"], true);
    assert!(!file.parent().unwrap().exists());
    let db = Database::open(&file).unwrap();
    let read = call(&mut server, 4, "projects_list", json!({}));
    assert_eq!(read["result"]["isError"], false);
    assert_eq!(read["result"]["content"][0]["text"], "[]");
    let forbidden = call(
        &mut server,
        5,
        "flow_record",
        json!({"acceptance":{"passed":true}}),
    );
    assert_eq!(forbidden["error"]["code"], -32602);
    drop(db);
    let marker = file.with_file_name("restore-state.json");
    fs::write(&marker, b"unfinished restore").unwrap();
    let pending = call(&mut server, 6, "projects_list", json!({}));
    assert_eq!(pending["result"]["isError"], true);
    assert_eq!(fs::read(marker).unwrap(), b"unfinished restore");
}

#[test]
fn mcp_rejects_access_during_exclusive_maintenance_then_recovers() {
    let (_dir, paths) = fixture();
    let file = paths.database_path();
    drop(Database::open(&file).unwrap());
    let guard = acquire_db_lock(&file, LockMode::Exclusive, Duration::from_secs(2)).unwrap();
    let mut server = Server::new(paths, false);
    initialize(&mut server);
    let blocked = call(&mut server, 3, "projects_list", json!({}));
    assert_eq!(blocked["result"]["isError"], true);
    drop(guard);
    let recovered = call(&mut server, 4, "projects_list", json!({}));
    assert_eq!(recovered["result"]["isError"], false);
    assert_eq!(recovered["result"]["content"][0]["text"], "[]");
}

/// 启动实际 MCP 二进制，按 stdio 发送协议帧，关闭输入后收集所有响应。
fn run_child(paths: &RuntimePaths, requests: &[Value]) -> Vec<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_projecthub-mcp"))
        .arg("--projecthub-root")
        .arg(&paths.root)
        .args(["--profile", "test", "--test-data-dir"])
        .arg(&paths.data_dir)
        .arg("--allow-write")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut input = child.stdin.take().unwrap();
        for request in requests {
            writeln!(input, "{request}").unwrap();
        }
    }
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn writable_mcp_child_reads_records_and_rejects_acceptance_while_service_is_open() {
    let (_dir, paths) = fixture();
    let mut service = Service::new(Database::open(&paths.database_path()).unwrap());
    let project = service
        .dispatch(
            "projects:save",
            json!({"request_id":new_id(), "data":{"name":"MCP 工具写入测试"}}),
        )
        .unwrap();
    let project_id = project["id"].as_str().unwrap().to_owned();
    let task = service
        .dispatch(
            "projects:save-task",
            json!({"request_id":new_id(), "project_id":project_id, "data":{"title":"登记结果"}}),
        )
        .unwrap();
    let task_id = task["id"].as_str().unwrap().to_owned();
    service.dispatch("projects:task-transition", json!({"request_id":new_id(), "project_id":project_id, "task_id":task_id, "expected_revision":1, "status":"IN_PROGRESS", "reason":"开工"})).unwrap();
    let request = |id: u32, name: &str, arguments: Value| json!({"jsonrpc":"2.0", "id":id, "method":"tools/call", "params":{"name":name,"arguments":arguments}});
    let record = json!({
        "project_id":project_id, "task_id":task_id, "request_id":new_id(), "expected_revision":2,
        "execution":{"actor":"隔离测试", "outcome":"SUCCESS", "summary":"已完成", "state":"mcp-test"},
        "verification":{"method":"TEST", "scope":"全部", "state":"mcp-test", "passed":true,
            "covers_scope":true, "notes":"隔离回归通过"}
    });
    let mut forbidden = record.clone();
    forbidden["acceptance"] = json!({"passed":true,"notes":"模型试图越权"});
    let replies = run_child(
        &paths,
        &[
            json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
                "protocolVersion":"2025-06-18", "capabilities":{}, "clientInfo":{"name":"test","version":"1"}
            }}),
            json!({"jsonrpc":"2.0", "method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0", "id":2, "method":"tools/list"}),
            request(3, "context_draft", json!({"project_id":project_id})),
            request(4, "flow_record", record.clone()),
            request(5, "flow_record", record),
            request(6, "flow_record", forbidden),
            request(7, "data_restore", json!({})),
        ],
    );
    assert_eq!(replies.len(), 7);
    assert_eq!(replies[0]["result"]["protocolVersion"], "2025-06-18");
    assert!(replies[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "flow_record" && t["annotations"]["readOnlyHint"] == false));
    assert_eq!(replies[2]["result"]["isError"], false, "{}", replies[2]);
    assert_eq!(replies[3]["result"]["isError"], false, "{}", replies[3]);
    assert_eq!(replies[3]["result"], replies[4]["result"]);
    assert_eq!(replies[5]["error"]["code"], -32602);
    assert_eq!(replies[6]["error"]["code"], -32602);
    let flow = service
        .dispatch(
            "flow:detail",
            json!({"project_id":project_id,"task_id":task_id}),
        )
        .unwrap();
    assert_eq!(flow["task"]["status"], "VERIFIED");
    assert_eq!(flow["executions"].as_array().unwrap().len(), 1);
    assert_eq!(flow["verifications"].as_array().unwrap().len(), 1);
    assert!(flow["acceptances"].as_array().unwrap().is_empty());
}

#[test]
fn stdio_writes_only_protocol_lines_and_ignores_notifications() {
    let (_dir, paths) = fixture();
    let mut server = Server::new(paths, false);
    let incoming = b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\nnot-json\n";
    let mut output = Vec::new();
    project_hub_core::mcp::serve(&mut server, &mut &incoming[..], &mut output).unwrap();
    let responses: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(responses.len(), 3);
    assert_eq!(responses[0]["id"], 1);
    assert_eq!(responses[1]["id"], 2);
    assert_eq!(responses[2]["error"]["code"], -32700);
}
