# Project Hub

本地优先的个人项目管理与交接记录桌面应用。它记录项目目标、阶段、任务、需求池和当前主线，保存不可变的交接快照，并把“执行 / 验证 / 人工验收”分开登记。工具不会自动运行 AI、不会替用户验收，也不提供云端同步。

当前公开版本：`v1.0.0`。源码、验证范围和 Windows 免安装包说明见 [v1.0.0 发布说明](docs/Release说明-v1.0.0.md)。

## 架构能力扩展（Eval v3）

- **本地化向量推理**：内置基于 `onnxruntime` 的 `bge-m3` 推理引擎，支持无网环境下的向量召回。
- **离线与混合检索**：通过 `Hybrid` 模式，优先本地语义召回，并支持自动回退至 API Key 远程 Embedding 兜底。
- **自动化验证评估**：新增 `python/tests/eval` 集成评测集，支持“离线规则冒烟”与“真实模型闭环评估”，确保召回与校验逻辑的确定性。

### 指标表现（Mock 测试）

| 评测 Arm | 样本数 | 准确率 (Accuracy) | Schema 合规率 | 指令注入防御率 |
| --- | --- | --- | --- | --- |
| Baseline | 24 | 100.0% | 100.0% | 100.0% |
| Hybrid | 24 | 100.0% | 100.0% | 100.0% |

- 技术栈：Tauri 2 + Rust + SQLite；前端 React 19 + TypeScript + Vite；Python 3.11+ (Local Embedding)。
- 平台：Windows x64，需要 WebView2。当前提供未签名的目录包，没有安装器、自动更新或云服务。
- 定位：单人本地使用，界面语言为中文。

## 获取与启动

本仓库是**源码仓库**。构建产物、程序和业务数据都不随 Git 分发，克隆后不能直接双击启动。

### 方式 A：使用已发布构建包（推荐）

1. 若本仓库 GitHub Releases 已提供附件，下载对应版本的 Windows x64 构建包；尚无附件时请按下节从源码构建。
2. 解压完整 `ProjectHub` 目录，保持其中 `release/` 结构。配套入口与源码仓库均统一指向 `release/tauri-v<版本>/ProjectHubTauri.exe`。
3. 双击根目录的 `启动 ProjectHub.cmd`。脚本固定使用 `live` 数据模式，程序缺失时停止，不回退历史版本。

正式分发包与源码升级命令 `npm run release:live` 都会生成匹配当前版本号目录的启动入口，不再依赖历史 `-ui7` 路径。

**升级前先做一致性备份并退出程序；新版只更新程序和配套入口，保留原根目录下整个 `data/`。** 不要删除旧使用目录后重新解压；回退先确认数据库兼容性。详见 [免安装版升级与数据保留规则](docs/工程运行说明.md#8-免安装版升级与数据保留规则)。

### 方式 B：从源码构建

1. 安装 Node.js 24、npm 11、Rust 工具链和 WebView2。
2. 安装依赖：`npm ci`
3. 类型检查：`npm run typecheck`
4. 构建候选程序：`npm run build`。该命令执行类型检查、Vite 和 Rust release 构建，输出到 `release/tauri-v1.0.0-candidate/`，不替换日常正式包。
5. 试用候选：`npm run tauri:candidate`

开发模式用 `npm run dev`，数据目录为 `data/tauri/dev`。所有数据都写在工程根的 `data/tauri/` 下，`live`、`candidate`、`dev` 互相隔离；该目录已被 Git 忽略，不会上传。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装前端依赖 |
| `npm run typecheck` | 检查 `src/`、`tests/` 与配置 |
| `npm test` | 运行 Vitest 前端与桥接测试 |
| `npm run test:rust` | 运行 Rust 后端回归测试（使用锁文件） |
| `npm run build` | 类型检查、Vite 与 Rust release 构建，输出候选桌面端及受控 CLI |
| `npm run release:live` | 自动备份现行 live 库与旧程序，将候选程序切换为正式入口 |
| `npm run package:portable` | 把已有候选整理为 v1.0.0 Windows x64 ZIP，不含用户数据 |
| `npm run cli -- <channel> [json]` | 源码仓库内通过受控 CLI 读写本地数据（封禁人工验收与整库恢复，免安装 ZIP 不含 CLI） |
| `npm run dev` | 启动 Tauri 开发窗口 |
| `npm run tauri:candidate` | 运行候选程序，使用独立候选数据目录 |

## 文档

- [客户端使用指南](docs/客户端使用指南.md)：从零登记项目、交接任务、登记结果与备份数据。
- [工程运行说明](docs/工程运行说明.md)：构建、测试、数据目录与版本边界。
- [文档入口](docs/README.md)：当前使用、设计与开发文档。
- [产品设计说明](PRODUCT.md)：定位、用户与产品原则。
- [贡献说明](CONTRIBUTING.md)：开发环境、分支与验证要求。
- [安全反馈](SECURITY.md)：如何私下报告安全问题。

## 许可证

MIT，详见 [LICENSE](LICENSE)。
