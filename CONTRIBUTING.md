# 贡献说明

欢迎提交问题与改进。Project Hub 是个人本地优先项目，贡献以“小范围、可验证、尊重现有实现”为原则。

## 开始前

- 先阅读 [README](README.md) 和 [工程运行说明](docs/工程运行说明.md)。
- 先开 Issue 讨论较大改动，避免重复工作。
- 使用简短中文说明问题、复现步骤和预期行为。

## 开发环境

- Windows x64，安装 WebView2。
- Node.js 24、npm 11、Rust 工具链、Python 3.11+ 和 uv。
- 在仓库根目录安装依赖：`npm ci` 和 `uv sync --directory python --locked`。
- Rust 回归测试会启动 `python/.venv` 中的 worker，因此运行 `npm run test:rust` 前必须完成 Python 环境同步。

## 分支与提交

- 从当前默认分支切出短期分支，例如 `fix/xxx` 或 `feat/xxx`。
- 提交信息简洁，说明做了什么与为什么，尽量使用中文。
- 不提交 `data/`、`release/`、`out/`、`artifacts/`、本地历史/阶段计划、`node_modules/`、密钥、真实数据库和个人路径配置。

## 验证

提交前至少运行：

```bash
npm run typecheck
npm test
npm run test:rust
npm run build
```

涉及桌面交互或数据迁移时，说明实际验证过的环境和边界；没有验证的内容不要写成已通过。

## Pull Request

- 描述改了什么、验证命令和结果、是否影响现有数据或 IPC 契约。
- 界面变化请附截图或说明。
- 不在一个 PR 中混入无关重构。
