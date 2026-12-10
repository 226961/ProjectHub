# Project Hub v1.3.1 发布说明

`1.3.1` 提供 Windows x64 免安装包和每用户 NSIS 安装包。本版修复 H02 草稿恢复同义查询的历史召回漏失，并补充安装版与 MCP 的本机技术验收。程序未签名，没有自动更新或云同步。

## 下载与校验

- [GitHub Release 和附件](https://github.com/226961/ProjectHub/releases/tag/v1.3.1)提供免安装 ZIP、ZIP 的 `.sha256` 校验文件和安装包。安装包使用下方列出的 SHA-256 校验。
- `ProjectHub-1.3.1-windows-x64.zip`：免安装版，解压完整 `ProjectHub` 目录后运行 `启动 ProjectHub.cmd`。
- `ProjectHub_1.3.1_x64-setup.exe`：每用户安装版，安装后从开始菜单打开 ProjectHub。
- 需要 Microsoft WebView2 Runtime；首次安装缺少运行时时会尝试联网下载。程序未签名，Windows 可能提示未知发布者。
- 构建来源：`main` 提交 `eccab8c5738a09622b26a33fe272c32c98363117`（含启动器版本目录变更）。
- [远程 CI](https://github.com/226961/ProjectHub/actions/runs/48260975316) 覆盖类型检查、Rust、前端、Python 测试、Eval 冒烟及候选构建，已通过。
- ZIP SHA-256：`c718854234c15b79059e64fc58fc7b707157dff69df6a6c036cad221e0bb98c3`。
- 安装包 SHA-256：`47dc442f8659e42e256f39b3b6649b1a09529ca5e504c1d7faa3b8697c36424f`。
- 包内桌面端 SHA-256：`5accd75ad53fc2a08b9c112794f507db07629e896455b2add12086ec42ec0dbd`；包内 MCP SHA-256：`00bb1b5317dedeaeb0b2b7f72387b83f7cfab2e31423a48798ab2a83168f4678`。

PowerShell 校验方式：

```powershell
(Get-FileHash .\ProjectHub-1.3.1-windows-x64.zip -Algorithm SHA256).Hash.ToLower()
(Get-FileHash .\ProjectHub_1.3.1_x64-setup.exe -Algorithm SHA256).Hash.ToLower()
```

校验和只用于完整性核对，不代替代码签名。

## 本版变化

- 修复草稿恢复场景的同义查询漏召回：Rust 在明确涉及未保存编辑内容且命中至少两组生命周期语义时，追加有限词面变体；短中文词面兜底与 FTS 候选合并，再由 Python 重排。
- 补充普通部署、重连和端口查询的回归，避免把无关进程管理问题误改成草稿恢复语义。
- H01-H06 共 10 条合成历史依赖样本接入四组对照；区分候选命中、Top-K 和核对判定。BM25 对照不调用向量；离线默认报告的混合组仍是 BM25_ONLY，另有测试向量验证混合排序，不能当作真实模型效果。
- 原生备份恢复测试在识别对话框后等待 1 秒，降低控件尚未就绪时的误报。

## 数据与升级边界

数据库结构为 v12，与 1.3.0 相同；本版本身不涉及 schema 迁移。真实 1.0.0 v10 隔离数据已验证升级到 1.3.1、旧版拒绝高版本库、损坏备份拒绝、备份恢复及重启回读。上述是隔离技术验证，不等于所有用户数据的跨版本升级或回退已验收。

免安装版继续使用根目录下 `data/tauri/live/`；安装版使用 `%LOCALAPPDATA%/ProjectHubData/live/`，程序与数据分开，普通覆盖安装和卸载不清理安装版数据目录。安装版不会自动查找、导入或合并免安装版记录。迁移前先生成带 `manifest.json` 和 `database.sqlite` 的完整备份，恢复会替换安装版当前数据，不合并；已有数据请先备份。

安装包和免安装包都不包含 Python 模块或虚拟环境，因此发布包中的 AI 检索和核对不可直接使用。源码构建时，桌面端会从运行根目录查找 `python/.venv` 和 `python/projecthub_ai/cli.py`，需要从源码仓库根目录启动并完成 `uv sync --directory python --locked`，再配置相应的模型密钥和模型目录。普通项目管理不依赖该环境。

## 已验证与未覆盖

- 本机安装包覆盖安装退出码为 0，安装前后 10 张业务表逐行一致，安装版用户库 schema v12、完整性检查通过。
- 真实安装版界面验证 H02 查询返回 6 条，正确草稿恢复决策排第一；原生桌面与备份恢复 11 项通过，MCP 无参只读访问用户库。
- 隔离 MCP 实际调用 8 个读工具和 7 个写工具，覆盖项目、阶段、任务、主线、记忆、执行与验证，幂等、修订冲突、拒绝人工验收和独立进程回读通过。
- 隔离库验证真实 v10 旧数据升级、损坏备份拒绝及恢复后重启回读；没有向安装版用户库写入测试数据。
- 未完成跨机器使用、全部升级/回退场景或真实模型效果验证；用户本人整版人工验收记录以实际客户端和管理数据为准。MCP 人工验收始终不向 AI 开放。

## 本机安装与回退

当前安装目录为 `C:/workspace/ProjectHub`，旧安装包、旧程序和安装前一致性备份均保留。发布不删除旧版本、用户数据或备份。安装前备份位于维护者本机 `artifacts/tmp/tauri/installer-h02-preinstall-*`；同一 D 盘的副本不代替异盘备份。

源码仓库不携带构建产物、用户数据库或本地验收流水。安装包、免安装包和校验文件作为 Release 附件分发，版本、来源提交和附件摘要保持一致。
