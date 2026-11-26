use project_hub_core::cli;

/// 本地受控 CLI 入口：复用核心业务层读写指定 profile 的 SQLite（WAL 并发安全），严禁人工验收和整库恢复。
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help") {
        eprintln!(
            "用法：projecthub-cli --projecthub-root <根目录> [--profile live|dev|candidate|test] [--test-data-dir <目录>] <channel> [json-input|-]"
        );
        std::process::exit(if args.is_empty() { 2 } else { 0 });
    }
    let result = cli::parse_args(args).and_then(cli::execute);
    let ok = result.is_ok();
    println!("{}", cli::wire(result));
    if !ok {
        std::process::exit(1);
    }
}
