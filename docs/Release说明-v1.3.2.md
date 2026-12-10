# Project Hub v1.3.2 发布说明

`1.3.2` 是真实模型评测修复版本，提供 Windows x64 免安装包和每用户 NSIS 安装包。程序未签名，没有自动更新或云同步。

## 下载与校验

- 下载免安装 ZIP、ZIP 的 `.sha256` 校验文件和安装包。安装包使用下方列出的 SHA-256 校验。 [GitHub Release 和附件](https://github.com/226961/ProjectHub/releases/tag/v1.3.2)
- `ProjectHub-1.3.2-windows-x64.zip`：解压完整 `ProjectHub` 目录后运行 `启动 ProjectHub.cmd`。
- `ProjectHub_1.3.2_x64-setup.exe`：安装后从开始菜单打开 ProjectHub。
- 需要 Microsoft WebView2 Runtime；首次安装缺少运行时时会尝试联网下载。程序未签名，Windows 可能提示未知发布者。
- 构建来源：`main` 提交 `9c5b66c40d51e8ed222e047323f03f233b224e5b`。
- 最终 CI：[48281156935](https://github.com/226961/ProjectHub/actions/runs/48281156935)，对应发布提交 `ddf0b864b676a2bbd20a57ca83672fb42823959e`，已通过。
- ZIP SHA-256：`5bb3202ab537cce22a89c0ed7ec283fd566ad67308cfe42bdb2bbdfca534f014`。
- 安装包 SHA-256：`f9291bd84d4095922c34d6ae7d8f1161ca4d891984bd4392710d182a94641854`。
- 包内桌面端 SHA-256：`40a080e25db89afd3b3130ab418e6f4e2d6e1e0cf13a6f0771b2d821c74f5eab`；包内 MCP SHA-256：`e45472d20c9d70b894a274c6ce64369acd0655c5c199da6ad731cf79b2dc2571`。

PowerShell 校验方式：

```powershell
(Get-FileHash .\ProjectHub-1.3.2-windows-x64.zip -Algorithm SHA256).Hash.ToLower()
(Get-FileHash .\ProjectHub_1.3.2_x64-setup.exe -Algorithm SHA256).Hash.ToLower()
```

校验和只用于完整性核对，不代替代码签名。

## 本版变化

- 修复真实模型在缺少历史约束时把未知规则误判为失败的问题。验收明确引用历史决策、旧约定或上轮交接时，必须从实际检索上下文中获得支持；没有相关记录或只有相似记录时返回 `INSUFFICIENT_EVIDENCE`，不得自行推断历史规则。
- 真实 Chat 和本地向量评测链路已验证：Chat 使用 `deepseek-v4.1-flash`，本地向量使用 `bge-m3-local`，实际返回 1024 维向量。
- 评测报告逐条记录实际模型名、输出摘要、风险警告、缺失项、候选来源、Top-4 来源、检索模式和错误；不包含密钥。
- 保留 1.3.1 的 H02 草稿恢复召回修复、跨场景防误命中和 MCP 权限边界；没有新增安装器自动更新、云同步或人工验收代办。

## 真实模型评测范围

本轮使用 `python/.env` 的配置，对 H01-H06 的 10 条合成样本运行真实模型四组对照：baseline 20%，BM25 100%，混合检索 100%，标准历史注入 100%，各组 Schema 合规率均为 100%。

H05 原先三次真实调用出现两次 GAP、一次证据不足；提示词修复后，三次独立调用均为证据不足，完整四组复测通过。这是本机、单模型、10 条合成样本的一次复测，不证明普遍准确率提升，不替代用户本人整版人工验收或跨机器验证。

## 数据与升级边界

数据库结构为 v12，与 1.3.1 相同；本版本不涉及 schema 迁移。免安装版继续使用根目录下 `data/tauri/live/`；安装版使用 `%LOCALAPPDATA%/ProjectHubData/live/`，程序与数据分开。安装版不会自动查找、导入或合并免安装版记录；迁移前先生成完整备份，恢复会替换当前数据，不合并。

安装包和免安装包都不包含 Python 模块或虚拟环境，因此发布包中的 AI 检索和核对不可直接使用。源码构建时，桌面端会从运行根目录查找 `python/.venv` 和 `python/projecthub_ai/cli.py`，需要从源码仓库根目录启动并完成 `uv sync --directory python --locked`，再配置相应的模型密钥和模型目录。普通项目管理不依赖该环境。

## 已验证与未覆盖

- 本机安装包覆盖安装和现有安装版入口已验证；MCP 无参只读、隔离读写、幂等、修订冲突和独立进程回读通过。
- 真实安装版 H02 查询和 MCP 读工具链路通过；用户库未被测试写入，完整性检查正常。
- 未完成跨机器使用、全部升级/回退场景或所有真实用户数据字段验证；用户本人整版人工验收以实际客户端和管理数据为准。人工验收和整库恢复不向 MCP 开放。

源码仓库不携带构建产物、用户数据库或本地原始报告；发布包和校验文件作为 Release 附件分发，版本、来源提交和附件摘要保持一致。
