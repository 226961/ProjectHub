# Project Hub

本地优先的个人项目管理与交接记录桌面应用。它记录项目目标、阶段、任务、需求池和当前主线，保存不可变的交接快照，并把“执行 / 验证 / 人工验收”分开登记。工具不会自动运行 AI、不会替用户验收，也不提供云端同步。

当前源码版本为 `v1.3.4`。[下载 Windows 免安装包和安装包](https://github.com/226961/ProjectHub/releases/tag/v1.3.4)，使用方式、验证范围和限制见 [v1.3.4 发布说明](docs/release-v1.3.4.md)。历史版本见 [v1.3.3 发布说明](docs/release-v1.3.3.md)、[v1.3.2 发布说明](docs/Release说明-v1.3.2.md)、[v1.3.1 发布说明](docs/Release说明-v1.3.1.md)、[v1.3.0 发布说明](docs/Release说明-v1.3.0.md)、[v1.2.0 发布说明](docs/Release说明-v1.2.0.md)、[v1.0.0 发布说明](docs/Release说明-v1.0.0.md)和 [v1.1.0 本地发布说明](docs/Release说明-v1.1.0.md)（1.1.0 未公开发布）。

## 架构与 AI 能力（Eval v3）

```mermaid
flowchart LR
  UI[React 19 + TypeScript] -->|Tauri IPC| Rust[Rust + Tauri]
  Rust --> DB[(SQLite：业务数据、FTS5、向量缓存、观测日志)]
  Rust -->|JSON stdin/stdout| Py[Python：结构化核对、混合检索、Eval]
  Py -->|可选 OpenAI 兼容 API| LLM[聊天与 Embedding 服务]
  Rust --> MCP[stdio MCP Server]
  MCP -->|受控工具| DB
```

- **本地向量检索**：支持 `bge-m3` ONNX 推理；也可配置 OpenAI 兼容 Embedding，结合 SQLite FTS5，通过 RRF 融合排序。
- **结构化证据核对**：Python 调用兼容 Chat Completions 的模型并校验结构化结果；任务状态仍由 Rust 规则和用户控制。
- **MCP 工具服务**：Rust 提供 stdio MCP 接口，默认只读；写入需显式启用，人工验收和整库恢复始终受限。支持项目、阶段、任务、主线和记忆管理；1.2.0 包仅开放执行与验证登记。接入方式见[工程运行说明](docs/工程运行说明.md#41-本地-mcp-接入)。
- **数据边界**：业务数据保存在本地 SQLite；AI 模型调用仅在配置外部服务时发生。使用外部 MCP 客户端时，避免提供真实项目隐私数据。

### Eval v3 实测指标

以下为对 24 条合成样本的一次 live 评测结果。源报告未记录模型和生成时间；[脱敏指标摘要](docs/eval-v3-样本指标.json)保留原始指标，模型和服务变化可能影响结果。

| 评测 Arm | 准确率 | 误通过率 | 注入拦截率 | Schema 合规率 | 平均延迟 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 87.5% | 0.0% | 100.0% | 95.8% | 5227 ms |
| Hybrid | 87.5% | 0.0% | 100.0% | 91.7% | 4257 ms |

[模型评测面板旧版截图](docs/model-evaluation.png)展示了本次评测的样本数和 Hybrid 准确率，页面现已扩展为两组指标对照。

- 技术栈：Tauri 2 + Rust + SQLite；前端 React 19 + TypeScript + Vite；Python 3.11+。
- 平台：Windows x64，需要 WebView2。提供未签名免安装包和 Windows 安装包；安装包使用和验证范围见[工程运行说明](docs/工程运行说明.md#9-windows-安装版)。当前没有自动更新或云服务。
- 定位：单人本地使用，界面语言为中文。

## 获取与启动

本仓库是**源码仓库**。构建产物、程序和业务数据都不随 Git 分发，克隆后不能直接双击启动。

### 方式 A：使用已发布构建包（推荐）

从 [v1.3.4 GitHub Release](https://github.com/226961/ProjectHub/releases/tag/v1.3.4) 下载 Windows x64 安装包或免安装 ZIP，按[发布说明](docs/release-v1.3.4.md)校验下载的文件。

- 下载**安装版**后运行安装包，从开始菜单打开 ProjectHub。数据位于 `%LOCALAPPDATA%/ProjectHubData/live/`。迁入旧便携版记录前，先备份两边已有的数据。详见 [Windows 安装与迁移说明](docs/工程运行说明.md#9-windows-安装版)。
- 下载**免安装版**后解压完整 `ProjectHub` 目录，保留其中的 `release/` 结构，再双击 `启动 ProjectHub.cmd`。数据位于解压目录下的 `data/tauri/live/`。

免安装包与源码升级命令 `npm run release:live` 生成的启动入口固定指向 `release/tauri-v<版本>/ProjectHubTauri.exe`，程序缺失时启动脚本会停止。

**免安装版升级前先做一致性备份并退出程序。** 升级时只更新程序和配套入口，保留原根目录下完整的 `data/`。回退前确认数据库兼容性。详见 [免安装版升级与数据保留规则](docs/工程运行说明.md#8-免安装版升级与数据保留规则)。

### 方式 B：从源码构建

1. 安装 Node.js 24、npm 11、Rust 工具链、WebView2、Python 3.11+ 和 uv。
2. 在仓库根目录依次运行 `npm ci` 和 `uv sync --directory python --locked` 安装依赖。
3. 类型检查：`npm run typecheck`
4. 构建候选程序：`npm run build`。该命令执行类型检查、Vite 和 Rust release 构建，输出到 `release/tauri-v<版本号>-candidate/`，不替换日常正式包。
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
| `npm run release:live` | 锁内快照后切换正式程序与启动器（Windows，需先退出所有 ProjectHub 进程） |
| `npm run package:portable` | 把已有候选整理为当前版本的 Windows x64 ZIP，不含用户数据 |
| `npm run cli -- <channel> [json]` | 受控 CLI；默认 live，要求安全能力及匹配的现有数据库，不自动升级正式库；免安装 ZIP 不含 CLI |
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
