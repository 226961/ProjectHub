import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {constants} from 'node:fs'
import {copyFile, lstat, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

/** 读取并验证 Windows x64 候选程序，缺失、非普通文件或 PE 格式不符时抛错。 */
async function readWindowsExecutable(path) {
  if (!(await lstat(path)).isFile()) throw new Error(`Candidate must be a regular executable file: ${path}`)
  const bytes = await readFile(path)
  const pe = bytes.length >= 64 ? bytes.readUInt32LE(60) : -1
  if (bytes.toString('ascii', 0, 2) !== 'MZ' || pe < 0 || pe + 6 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664) {
    throw new Error(`Candidate is not a Windows x64 PE executable: ${path}`)
  }
  return bytes
}

/** 从 root 的已构建候选创建独立 ZIP；只复制白名单文件，返回新产物目录，缺包或版本不一致时抛错。 */
export async function createPortablePackage(root) {
  if (process.platform !== 'win32') throw new Error('Portable packaging currently requires Windows and PowerShell 7')
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const tauri = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
  const cargo = await readFile(join(root, 'src-tauri/Cargo.toml'), 'utf8')
  const sourceLauncher = await readFile(join(root, '启动 ProjectHub.cmd'), 'utf8')
  const sourceExecutable = /set "PROJECTHUB_EXE=%~dp0([^"]+)"/.exec(sourceLauncher)?.[1]?.replaceAll('\\', '/')
  if (!sourceExecutable) throw new Error('Source launcher must declare its pinned executable')
  const schemaSource = await readFile(join(root, 'src-tauri/src/database.rs'), 'utf8')
  const schemaVersion = Number(/SCHEMA_VERSION: i64 = (\d+)/.exec(schemaSource)?.[1])
  const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1]
  if (pkg.name !== 'project-hub' || !/^\d+\.\d+\.\d+$/.test(pkg.version) || pkg.version !== tauri.version || pkg.version !== cargoVersion || !schemaVersion) {
    throw new Error('Package, Tauri and Cargo versions must match, with a valid database schema')
  }
  const candidateDir = join(root, `release/tauri-v${pkg.version}-candidate`)
  const bytes = await readWindowsExecutable(join(candidateDir, 'ProjectHubTauri.exe'))
  const mcpBytes = await readWindowsExecutable(join(candidateDir, 'projecthub-mcp.exe'))
  const basename = `ProjectHub-${pkg.version}-windows-x64`
  const parent = join(root, 'release/portable')
  await mkdir(parent, {recursive:true})
  const directory = await mkdtemp(join(parent, `${basename}-`))
  const staging = join(directory, 'ProjectHub')
  const executable = `release/tauri-v${pkg.version}/ProjectHubTauri.exe`
  const mcpExecutable = `release/tauri-v${pkg.version}/projecthub-mcp.exe`
  const contents = {
    'package.json': JSON.stringify({name:'project-hub', version:pkg.version}, null, 2) + '\n',
    '启动 ProjectHub.cmd': [
      '@echo off', 'setlocal',
      `set "PROJECTHUB_EXE=%~dp0${executable.replaceAll('/', '\\')}"`,
      'if not exist "%PROJECTHUB_EXE%" (',
      '  echo ERROR: The matching Project Hub program is missing.',
      '  echo Expected: "%PROJECTHUB_EXE%"',
      '  echo No historical or development version will be launched.',
      '  pause', '  exit /b 1', ')',
      'start "" "%PROJECTHUB_EXE%" --projecthub-root "%~dp0." --profile live',
      'if errorlevel 1 exit /b 1', 'exit /b 0', '',
    ].join('\r\n'),
    '使用说明.md': `# Project Hub ${pkg.version} Windows 免安装试用包

本地未发布、未签名的 Windows x64 程序，数据库结构 v${schemaVersion}。请安装 WebView2；普通使用不需要 Node.js、Rust 或管理员权限。候选包包含本地 MCP，接入及写入权限说明见工程运行说明 4.1 节。

## 首次使用

解压完整 ProjectHub 文件夹到普通用户可写的位置，再双击“启动 ProjectHub.cmd”。不要直接运行 EXE 或只移动启动脚本。首次启动会在本目录 data/tauri/live/ 创建空库，包内没有用户数据。不要放到 Program Files 等受保护目录。

## 升级与回退

先在旧程序生成一致性备份，保存到使用目录之外，再保存表单、退出所有 Project Hub 进程。先将新 ZIP 解压到临时目录，再把新版本 release 子目录加入原使用目录，并更新配套启动入口、根 package.json、许可证及说明；保留旧程序和旧入口副本，不删除原使用目录，不覆盖 data/。从原根目录启动并核对应用版本、结构版本、原数据库完整路径和已有记录，关闭重启后再做升级后备份。

当前包未宣称完成与某个上一公开版本之间的升级或回退验收。应用版本和 schema 独立编号；仅在实际结构升级时生成本地升级前快照，不能替代手动完整备份。禁止用旧程序强开高版本数据库或修改 user_version 伪装降级。需退回旧备份时，先保留当前数据，再在独立目录使用匹配旧版的恢复流程；旧备份之后新增的记录不会合并。

备份包含管理记录，不包含外部项目源码或附件。删除整个使用目录会连同 data/ 一起删除；旧版本与备份不自动清理。搬家需退出后复制整个目录，验证新位置后再决定是否删除旧副本。

## 更多说明

[客户端使用指南](docs/客户端使用指南.md) · [工程运行及完整升级规则](docs/工程运行说明.md#8-免安装版升级与数据保留规则)

根 package.json 只是程序识别当前目录的必要标识，没有开发依赖。工程说明中 npm、开发模式和候选构建章节面向源码仓库，不需要在本包中执行。程序资源已嵌入 EXE，没有安装器或自动更新。
`,
  }
  // 随包说明必须指向本包程序，不携带源码仓库本机入口的旧版本目录。
  for (const path of ['docs/客户端使用指南.md', 'docs/工程运行说明.md']) {
    contents[path] = (await readFile(join(root, path), 'utf8'))
      .replaceAll(sourceExecutable, executable)
      .replaceAll('[文档入口](README.md)', '文档入口（仅源码仓库提供）')
      .replaceAll('[总体设计文档 V1.1](总体设计文档V1.1.md)', '总体设计文档 V1.1（仅源码仓库提供）')
  }
  const copies = [
    ['LICENSE', 'LICENSE'],
    [null, executable],
    [null, mcpExecutable],
  ]
  for (const [path, text] of Object.entries(contents)) {
    await mkdir(dirname(join(staging, path)), {recursive:true})
    await writeFile(join(staging, path), text, {flag:'wx'})
  }
  for (const [source, target] of copies) {
    await mkdir(dirname(join(staging, target)), {recursive:true})
    if (source) await copyFile(join(root, source), join(staging, target), constants.COPYFILE_EXCL)
    else await writeFile(join(staging, target), target === executable ? bytes : mcpBytes, {flag:'wx'})
  }
  const sha256 = value => createHash('sha256').update(value).digest('hex')
  const files = []
  for (const path of [...Object.keys(contents), ...copies.map(([, target]) => target)].sort()) {
    const data = await readFile(join(staging, path))
    files.push({path, bytes:data.length, sha256:sha256(data)})
  }
  const manifest = {format:1, appVersion:pkg.version, schemaVersion, platform:'windows-x64', status:'local-unpublished', signed:false, createdAt:new Date().toISOString(), files}
  await writeFile(join(staging, 'release-info.json'), JSON.stringify(manifest, null, 2) + '\n', {flag:'wx'})
  const zip = join(directory, `${basename}.zip`)
  await new Promise((accept, reject) => {
    const child = spawn('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:PROJECTHUB_PACKAGE_STAGE,$env:PROJECTHUB_PACKAGE_ZIP,[IO.Compression.CompressionLevel]::Optimal,$true)'], {
      env:{...process.env, PROJECTHUB_PACKAGE_STAGE:staging, PROJECTHUB_PACKAGE_ZIP:zip}, stdio:'inherit', windowsHide:true,
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? accept() : reject(new Error(`ZIP creation failed: ${code}`)))
  })
  const zipSha256 = sha256(await readFile(zip))
  await writeFile(`${zip}.sha256`, `${zipSha256}  ${basename}.zip\n`, {flag:'wx'})
  const recordedSha256 = (await readFile(`${zip}.sha256`, 'utf8')).trim().split(/\s+/)[0]
  if (recordedSha256 !== zipSha256) throw new Error(`ZIP SHA-256 mismatch: ${recordedSha256} !== ${zipSha256}`)
  return {directory, staging, zip, zipSha256, appVersion:pkg.version, schemaVersion, files:files.length + 1}
}
