use project_hub_core::{
    common::new_id,
    database::{acquire_db_lock, Database, LockMode},
    mcp::Server,
    paths::RuntimePaths,
    service::Service,
};
use serde_json::{json, Value};
use std::time::Duration;
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};
use tempfile::TempDir;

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
    assert_eq!(names.len(), 8);
    drop(names);
    let mut writable = Server::new(fixture().1, true);
    initialize(&mut writable);
    let listed = writable
        .handle(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .unwrap();
    let writable_names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for name in [
        "projects_save",
        "phases_save",
        "tasks_save",
        "tasks_transition",
        "projects_set_mainline",
        "memory_save",
    ] {
        assert!(writable_names.contains(&name), "缺少工具 {name}");
    }
    assert_eq!(writable_names.len(), 15);
    let all_tools = listed["result"]["tools"].as_array().unwrap();
    for name in [
        "projects_save",
        "phases_save",
        "tasks_save",
        "tasks_transition",
        "projects_set_mainline",
        "memory_save",
    ] {
        let item = all_tools.iter().find(|item| item["name"] == name).unwrap();
        assert_eq!(item["annotations"]["readOnlyHint"], false);
        assert_eq!(item["annotations"]["destructiveHint"], true, "{name}");
    }
    let phase = all_tools
        .iter()
        .find(|item| item["name"] == "phases_save")
        .unwrap();
    let description = phase["inputSchema"]["properties"]["data"]["properties"]["position"]
        ["description"]
        .as_str()
        .unwrap_or("");
    assert!(
        description.contains("0") && description.contains("已有") && description.contains("最大")
    );
    assert_eq!(
        all_tools
            .iter()
            .find(|item| item["name"] == "flow_record")
            .unwrap()["annotations"]["destructiveHint"],
        false
    );
    let names: Vec<_> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for name in [
        "flow_record",
        "projects_save",
        "phases_save",
        "tasks_save",
        "tasks_transition",
        "projects_set_mainline",
        "memory_save",
    ] {
        assert!(!names.contains(&name));
        assert_eq!(
            call(&mut server, 20, name, json!({}))["error"]["code"],
            -32602
        );
    }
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

/// 实际无参入口只提供读取工具；此用例只发现工具，不打开或创建用户数据库。
#[cfg(all(windows, feature = "nsis-installed"))]
#[test]
fn installed_mcp_child_defaults_to_read_only() {
    let temp = tempfile::tempdir().unwrap();
    let exe = env!("CARGO_BIN_EXE_projecthub-mcp");
    let mut child = Command::new(exe)
        .current_dir(temp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut input = child.stdin.take().unwrap();
        writeln!(input, "{}", json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}})).unwrap();
        writeln!(input, "{}", json!({"jsonrpc":"2.0","method":"notifications/initialized"})).unwrap();
        writeln!(input, "{}", json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let stdout = String::from_utf8(output.stdout).unwrap();
    let tools = stdout.lines().map(|line| serde_json::from_str::<Value>(line).unwrap())
        .find(|frame| frame["id"] == 2).unwrap();
    let names: Vec<_> = tools["result"]["tools"].as_array().unwrap().iter()
        .map(|tool| tool["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"projects_list"));
    for name in ["flow_record", "projects_save", "phases_save", "tasks_save", "tasks_transition", "projects_set_mainline", "memory_save"] {
        assert!(!names.contains(&name));
    }
    assert!(!Command::new(exe).current_dir(temp.path()).arg("--allow-write").output().unwrap().status.success());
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

/// 通过真实 MCP 子进程调用单个工具；每次使用新连接，验证重连后的持久化。
fn child_tool(paths: &RuntimePaths, name: &str, arguments: Value) -> Value {
    let replies = run_child(
        paths,
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":arguments}}),
        ],
    );
    assert_eq!(replies.len(), 2);
    replies[1].clone()
}

/// 读取 MCP 工具返回的业务数据，保留失败响应以便定位。
fn child_value(paths: &RuntimePaths, name: &str, arguments: Value) -> Value {
    let result = child_tool(paths, name, arguments);
    assert_eq!(result["result"]["isError"], false, "{result}");
    serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn save_tools_reject_unpaired_id_and_revision_without_creating_records() {
    let (_dir, paths) = fixture();
    drop(Database::open(&paths.database_path()).unwrap());
    let project = child_value(
        &paths,
        "projects_save",
        json!({"request_id":new_id(),"data":{"name":"原项目"}}),
    );
    let project_id = project["id"].as_str().unwrap();
    let cases = [
        ("projects_save", json!({"data":{"name":"项目"}})),
        (
            "phases_save",
            json!({"project_id":project_id,"data":{"name":"阶段"}}),
        ),
        (
            "tasks_save",
            json!({"project_id":project_id,"data":{"title":"任务"}}),
        ),
    ];
    for (name, base) in cases {
        for (id, revision) in [(Value::Null, json!(1)), (json!(new_id()), Value::Null)] {
            let mut request = base.clone();
            request["request_id"] = json!(new_id());
            request["id"] = id;
            request["expected_revision"] = revision;
            let response = child_tool(&paths, name, request);
            assert_eq!(response["error"]["code"], -32602, "{name}: {response}");
        }
    }
    let projects = child_value(&paths, "projects_list", json!({}));
    assert_eq!(projects.as_array().unwrap().len(), 1);
    let detail = child_value(&paths, "projects_detail", json!({"project_id":project_id}));
    assert!(detail["phases"].as_array().unwrap().is_empty());
    assert!(detail["tasks"].as_array().unwrap().is_empty());
}

#[test]
fn mcp_child_manages_project_and_task_to_verified() {
    let (_dir, paths) = fixture();
    drop(Database::open(&paths.database_path()).unwrap());
    let create = json!({"request_id":new_id(),"data":{"name":"隔离项目","goal":"保留目标"}});
    let project = child_value(&paths, "projects_save", create.clone());
    assert_eq!(
        child_value(&paths, "projects_save", create.clone()),
        project
    );
    let mut changed = create.clone();
    changed["data"]["name"] = json!("同请求不同项目");
    assert_eq!(
        child_tool(&paths, "projects_save", changed)["result"]["isError"],
        true
    );
    let project_id = project["id"].as_str().unwrap();
    let list = child_value(&paths, "projects_list", json!({}));
    assert_eq!(list.as_array().unwrap().len(), 1);

    child_value(
        &paths,
        "memory_save",
        json!({"request_id":new_id(),"project_id":project_id,"data":{"constraints":"保留约束","next_step":"开始"}}),
    );
    let phase = child_value(
        &paths,
        "phases_save",
        json!({"request_id":new_id(),"project_id":project_id,"data":{"name":"第一阶段"}}),
    );
    let phase_id = phase["id"].as_str().unwrap();
    let task = child_value(
        &paths,
        "tasks_save",
        json!({"request_id":new_id(),"project_id":project_id,"data":{"title":"完成闭环","phase_id":phase_id,"scope":"完整范围"}}),
    );
    let task_id = task["id"].as_str().unwrap();
    let key = json!({"project_id":project_id,"task_id":task_id});
    let detail = child_value(&paths, "projects_detail", json!({"project_id":project_id}));
    let project_revision = detail["project"]["revision"].as_i64().unwrap();
    let project_data = json!({"name":detail["project"]["name"],"directory":detail["project"]["directory"],"goal":detail["project"]["goal"],"tech_stack":detail["project"]["tech_stack"],"version":"候选","tags":detail["project"]["tags"],"priority":detail["project"]["priority"]});
    child_value(
        &paths,
        "projects_save",
        json!({"request_id":new_id(),"id":project_id,"expected_revision":project_revision,"data":project_data}),
    );
    let detail = child_value(&paths, "projects_detail", json!({"project_id":project_id}));
    assert_eq!(detail["project"]["goal"], "保留目标");
    let phase_before = detail["phases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == phase_id)
        .unwrap();
    child_value(
        &paths,
        "phases_save",
        json!({"request_id":new_id(),"project_id":project_id,"id":phase_id,"expected_revision":phase_before["revision"],"data":{"name":"第一阶段","goal":"阶段目标","position":phase_before["position"]}}),
    );
    let flow = child_value(&paths, "flow_detail", key.clone());
    let task_data = json!({"title":flow["task"]["title"],"description":flow["task"]["description"],"scope":flow["task"]["scope"],"non_goals":flow["task"]["non_goals"],"acceptance":flow["task"]["acceptance"],"phase_id":flow["task"]["phase_id"],"priority":2});
    child_value(
        &paths,
        "tasks_save",
        json!({"request_id":new_id(),"project_id":project_id,"id":task_id,"expected_revision":flow["task"]["revision"],"data":task_data}),
    );
    let flow = child_value(&paths, "flow_detail", key.clone());
    assert_eq!(flow["task"]["scope"], "完整范围");
    let detail = child_value(&paths, "projects_detail", json!({"project_id":project_id}));
    let project_revision = detail["project"]["revision"].as_i64().unwrap();
    child_value(
        &paths,
        "projects_set_mainline",
        json!({"request_id":new_id(),"project_id":project_id,"expected_revision":project_revision,"phase_id":phase_id,"task_id":task_id,"reason":"开始任务"}),
    );
    let flow = child_value(&paths, "flow_detail", key.clone());
    let revision = flow["task"]["revision"].as_i64().unwrap();
    let transition = |status: &str, expected_revision, reason: &str| json!({"request_id":new_id(),"project_id":project_id,"task_id":task_id,"expected_revision":expected_revision,"status":status,"reason":reason});
    child_value(
        &paths,
        "tasks_transition",
        transition("IN_PROGRESS", revision, "开工"),
    );
    let flow = child_value(&paths, "flow_detail", key.clone());
    let revision = flow["task"]["revision"].as_i64().unwrap();
    let epoch = flow["task"]["work_epoch"].clone();
    assert_eq!(
        child_tool(
            &paths,
            "tasks_transition",
            transition("BLOCKED", revision - 1, "过期")
        )["result"]["isError"],
        true
    );
    child_value(
        &paths,
        "tasks_transition",
        transition("BLOCKED", revision, "等待依赖"),
    );
    let blocked = child_value(&paths, "flow_detail", key.clone());
    child_value(
        &paths,
        "tasks_transition",
        transition(
            "RESUME",
            blocked["task"]["revision"].as_i64().unwrap(),
            "恢复",
        ),
    );
    let flow = child_value(&paths, "flow_detail", key.clone());
    assert_eq!(flow["task"]["work_epoch"], epoch);
    let revision = flow["task"]["revision"].as_i64().unwrap();
    assert_eq!(
        child_tool(
            &paths,
            "tasks_transition",
            transition("ACCEPTED", revision, "越权")
        )["result"]["isError"],
        true
    );
    assert_eq!(
        child_tool(
            &paths,
            "tasks_transition",
            transition("IMPLEMENTED", revision, "绕过证据")
        )["result"]["isError"],
        true
    );
    child_value(
        &paths,
        "flow_record",
        json!({"request_id":new_id(),"project_id":project_id,"task_id":task_id,"expected_revision":revision,
        "execution":{"actor":"隔离测试","outcome":"SUCCESS","summary":"实际执行","state":"完成"},
        "verification":{"method":"TEST","scope":"完整范围","state":"完成","passed":true,"covers_scope":true,"notes":"验证通过"}}),
    );
    let flow = child_value(&paths, "flow_detail", key);
    assert_eq!(flow["task"]["status"], "VERIFIED");
    assert_eq!(flow["executions"].as_array().unwrap().len(), 1);
    assert_eq!(flow["verifications"].as_array().unwrap().len(), 1);
    assert!(flow["acceptances"].as_array().unwrap().is_empty());
    let memory = child_value(&paths, "memory_detail", json!({"project_id":project_id}));
    child_value(
        &paths,
        "memory_save",
        json!({"request_id":new_id(),"project_id":project_id,"expected_revision":memory["memory"]["revision"],
        "data":{"constraints":memory["memory"]["constraints"],"key_directories":memory["memory"]["key_directories"],"run_entry":memory["memory"]["run_entry"],"data_location":memory["memory"]["data_location"],"next_step":"等待验收"}}),
    );
    let memory = child_value(&paths, "memory_detail", json!({"project_id":project_id}));
    assert_eq!(memory["memory"]["constraints"], "保留约束");
    assert_eq!(memory["memory"]["next_step"], "等待验收");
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
