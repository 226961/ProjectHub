# Rust 兼容回归的合成夹具

legacy-v4.json 与 legacy-v5.json 是旧 TypeScript 后端在 2026-11-10 生成的虚构数据，保留请求回执、默认字段、历史 rowid、快照原文及 B1 修订，不含真实业务数据。

Rust 的 src-tauri/tests/compatibility.rs 仍通过 include_str 直接读取它们，所以本目录属于当前测试依赖，不能随旧代码移走。本次没有重新生成或修改 JSON 正文。

旧生成器、旧 TypeScript 服务及其锁文件仅保存在维护者本地归档中，不属于公开构建依赖。正常运行 Rust 回归直接使用本目录的固定合成夹具，不需要安装或启动 Electron；不要为了让测试通过手改夹具预期。
