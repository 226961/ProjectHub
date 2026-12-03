use project_hub_core::cli;

/// 本地受控 CLI 入口：复用核心业务层读写指定 profile 的 SQLite（WAL 并发安全），严禁人工验收和整库恢复。
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // npm 包装入口在执行任何业务命令前确认二进制具备 live 库保护；此查询不访问数据库。
    if args.len() == 1 && args[0] == "--cli-safety-version" {
        println!("projecthub-cli-live-safety-v1");
        return;
    }
    if args.first().is_some_and(|value| value == "--release-guard-v1") {
        if args.len() != 3 {
            eprintln!("发布守卫需要绝对项目根和操作标识");
            std::process::exit(2);
        }
        if let Err(error) = project_hub_core::release_guard::run(std::path::Path::new(&args[1]), &args[2]) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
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
