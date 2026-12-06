use project_hub_core::{
    error::{AppError, AppResult},
    mcp,
    paths::RuntimePaths,
};

/// 启动 MCP：安装版无参访问用户库且仅只读；显式路径保留原有写入开关。
fn startup() -> AppResult<mcp::Server> {
    let mut args = std::env::args().skip(1).peekable();
    #[cfg(all(windows, feature = "nsis-installed"))]
    if args.peek().is_none() {
        return Ok(mcp::Server::new(RuntimePaths::installed()?, false));
    }
    let mut allow_write = false;
    let mut paths_args = Vec::new();
    while let Some(arg) = args.next() {
        if arg == "--allow-write" {
            if allow_write {
                return Err(AppError::invalid("--allow-write 参数重复"));
            }
            allow_write = true;
            continue;
        }
        paths_args.push(arg.clone());
        if matches!(
            arg.as_str(),
            "--projecthub-root" | "--profile" | "--test-data-dir"
        ) {
            paths_args.push(
                args.next()
                    .ok_or_else(|| AppError::invalid("启动参数缺少值"))?,
            );
        }
    }
    let (paths, _) = RuntimePaths::from_args(paths_args)?;
    Ok(mcp::Server::new(paths, allow_write))
}

/// stdio MCP 入口：所有诊断写 stderr，标准输出只写合法 JSON-RPC 响应。
fn main() {
    let mut server = match startup() {
        Ok(server) => server,
        Err(error) => {
            eprintln!("ProjectHub MCP 无法启动：{error}");
            std::process::exit(2);
        }
    };
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    if let Err(error) = mcp::serve(&mut server, &mut stdin.lock(), &mut stdout.lock()) {
        eprintln!("ProjectHub MCP 通信失败：{error}");
        std::process::exit(1);
    }
}
