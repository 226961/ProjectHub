import { spawn, execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { constants, existsSync } from 'node:fs'
import { copyFile, mkdir, access, readFile, readdir, mkdtemp } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mode = process.argv[2]
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const candidateDir = join(root, `release/tauri-v${version}-candidate`)
const executable = join(candidateDir, 'ProjectHubTauri.exe')
const candidateCli = join(candidateDir, 'projecthub-cli.exe')
const candidateMcp = join(candidateDir, 'projecthub-mcp.exe')
const liveDir = join(root, `release/tauri-v${version}`)
const liveCli = join(liveDir, 'projecthub-cli.exe')

async function run(command, args, cwd = root, env = process.env) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code, signal) => code === 0 ? resolveRun() : reject(new Error(`${command} exited ${code ?? signal}`)))
  })
}

/**
 * 检查当前目录下是否仍有 ProjectHub 桌面、CLI 或 MCP 进程（旧版本不认新锁）。
 * 命令行或程序路径包含项目根即视为冲突；ignorePid 用于排除本次发布守卫自身。
 */
async function ensureProjectHubNotRunning(ignorePid = null) {
  if (process.platform !== 'win32') return
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='ProjectHubTauri.exe' OR Name='projecthub-cli.exe' OR Name='projecthub-mcp.exe'\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 15000 },
  )
  const raw = stdout.trim()
  if (!raw) return
  const parsed = JSON.parse(raw)
  const list = Array.isArray(parsed) ? parsed : [parsed]
  const normalize = value => String(value ?? '').replaceAll('/', '\\').toLowerCase()
  const rootKey = normalize(root)
  const conflicts = list.filter(item => item?.ProcessId !== ignorePid
    && (normalize(item?.CommandLine).includes(rootKey) || normalize(item?.ExecutablePath).startsWith(rootKey)))
  if (conflicts.length > 0) {
    throw new Error(`检测到当前目录的 ProjectHub 程序正在运行（PID: ${conflicts.map(c => c.ProcessId).join(', ')}），请先退出桌面端、CLI 和 MCP 后再发布。`)
  }
}

/** 计算文件 SHA-256，供发布守卫在持锁期间复核。 */
async function sha256File(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

/**
 * 发布候选为正式版：候选 CLI 作为守卫持有数据库独占锁并完成一致性快照，
 * 锁内复核暂存程序与旧启动器，再不覆盖地提交版本目录并原子替换启动器。
 * 任一步失败都保留现场（暂存目录、快照、旧入口），不自动重试或回滚数据。
 */
async function releaseCandidateToLive() {
  if (process.platform !== 'win32') throw new Error('正式发布仅支持 Windows。')
  await access(executable)
  await access(candidateCli)
  await access(candidateMcp)
  const launcher = join(root, '启动 ProjectHub.cmd')
  await access(launcher)
  if (existsSync(liveDir)) throw new Error(`正式版本目录已存在，拒绝覆盖：${liveDir}`)
  const { assertCliSafety } = await import('./lib/cli-safety.mjs')
  await assertCliSafety(candidateCli)
  await ensureProjectHubNotRunning()
  const executableSha256 = await sha256File(executable)
  const cliSha256 = await sha256File(candidateCli)
  const mcpSha256 = await sha256File(candidateMcp)
  const launcherSha256 = await sha256File(launcher)
  const operation = randomUUID()
  const stage = join(root, 'release', `.stage-${operation}`)
  await mkdir(stage)
  await copyFile(executable, join(stage, 'ProjectHubTauri.exe'), constants.COPYFILE_EXCL)
  await copyFile(candidateCli, join(stage, 'projecthub-cli.exe'), constants.COPYFILE_EXCL)
  await copyFile(candidateMcp, join(stage, 'projecthub-mcp.exe'), constants.COPYFILE_EXCL)
  const { startReleaseGuard } = await import('./lib/release-guard.mjs')
  let guard
  try {
    guard = await startReleaseGuard(candidateCli, root, operation)
  } catch (error) {
    throw new Error(`发布守卫未就绪，正式入口未切换；暂存目录保留在 ${stage}：${error.message}`)
  }
  // 快照已在锁内完成；旧版本程序不认新锁，所以持锁后再确认一次没有其他进程。
  try {
    await ensureProjectHubNotRunning(guard.pid)
  } catch (error) {
    await guard.abort().catch(abortError => { error.message += `；守卫取消也失败：${abortError.message}` })
    throw new Error(`${error.message}；正式入口未切换，快照保留在 ${guard.ready.snapshot}`)
  }
  const committed = await guard.commit({ releaseVersion: version, executableSha256, cliSha256, mcpSha256, launcherSha256 })
  console.log(JSON.stringify({
    promoted: true,
    version,
    liveDirectory: committed.directory,
    sha256: executableSha256,
    cliSha256,
    mcpSha256,
    schemaVersionAtSnapshot: guard.ready.schema_version,
    databaseSnapshot: guard.ready.snapshot,
    previousLauncherBackup: join(dirname(guard.ready.snapshot), '启动 ProjectHub.cmd.backup'),
  }, null, 2))
}

/** 检查并生成桌面前端，便携和安装候选共用同一个构建入口。 */
async function buildFrontend() {
  await run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'])
  const { build } = await import('vite')
  await build({ configFile: join(root, 'vite.config.ts') })
}

/** 在独立 Cargo 目录生成安装候选，并保留每次候选的独立副本和摘要。 */
async function buildInstaller() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('安装候选需要 Windows x64。')
  const targetDir = join(root, 'artifacts/tmp/tauri/installer-target')
  const target = 'x86_64-pc-windows-msvc'
  await buildFrontend()
  await run(process.execPath, [
    'node_modules/@tauri-apps/cli/tauri.js', 'build', '--ci', '--no-sign',
    '--config', join(root, 'src-tauri/tauri.installer.conf.json'), '--target', target,
    '--features', 'desktop,nsis-installed', '--', '--locked', '--no-default-features',
  ], root, { ...process.env, CARGO_TARGET_DIR: targetDir })
  const bundleDir = join(targetDir, target, 'release/bundle/nsis')
  const installer = (await readdir(bundleDir)).find(name => name.endsWith('-setup.exe') && name.includes(`_${version}_`))
  if (!installer) throw new Error(`未找到 ${version} NSIS 安装候选。`)
  const outputRoot = join(root, 'release/installer')
  await mkdir(outputRoot, { recursive: true })
  const output = join(await mkdtemp(join(outputRoot, `ProjectHub-${version}-`)), installer)
  await copyFile(join(bundleDir, installer), output, constants.COPYFILE_EXCL)
  console.log(JSON.stringify({ installer: output, sha256: await sha256File(output) }, null, 2))
}

try {
  if (mode === 'build') {
    await buildFrontend()
    await run('cargo', ['build', '--locked', '--release', '--features', 'custom-protocol', '--bin', 'ProjectHubTauri', '--bin', 'projecthub-cli', '--bin', 'projecthub-mcp'], join(root, 'src-tauri'))
    await mkdir(candidateDir, { recursive: true })
    await copyFile(join(root, 'artifacts/tmp/tauri/target/release/ProjectHubTauri.exe'), executable)
    await copyFile(join(root, 'artifacts/tmp/tauri/target/release/projecthub-cli.exe'), candidateCli)
    await copyFile(join(root, 'artifacts/tmp/tauri/target/release/projecthub-mcp.exe'), candidateMcp)
    console.log(`Candidate only (official launcher unchanged): ${executable}`)
  } else if (mode === 'dev') {
    const { createServer } = await import('vite')
    const server = await createServer({ configFile: join(root, 'vite.config.ts') })
    await server.listen()
    try { await run('cargo', ['run', '--locked', '--bin', 'ProjectHubTauri', '--', '--projecthub-root', root, '--profile', 'dev'], join(root, 'src-tauri')) }
    finally { await server.close() }
  } else if (mode === 'portable') {
    const { createPortablePackage } = await import('./lib/portable-package.mjs')
    console.log(JSON.stringify(await createPortablePackage(root), null, 2))
  } else if (mode === 'installer') {
    await buildInstaller()
  } else if (mode === 'candidate') {
    await access(executable)
    await run(executable, ['--projecthub-root', root, '--profile', 'candidate'])
  } else if (mode === 'release-live') {
    await releaseCandidateToLive()
  } else if (mode === 'mcp') {
    await access(candidateMcp)
    const rest = process.argv.slice(3)
    const hasRoot = rest.some(arg => arg === '--projecthub-root' || arg.startsWith('--projecthub-root='))
    const finalArgs = hasRoot ? rest : ['--projecthub-root', root, ...rest]
    await run(candidateMcp, finalArgs, root)
  } else if (mode === 'cli') {
    const cliBin = existsSync(liveCli) ? liveCli : existsSync(candidateCli) ? candidateCli : join(root, 'artifacts/tmp/tauri/target/release/projecthub-cli.exe')
    await access(cliBin)
    // 旧候选 CLI 仍可能自动迁移 live 库；先确认实际二进制已实现保护，再允许执行命令。
    const {assertCliSafety} = await import('./lib/cli-safety.mjs')
    await assertCliSafety(cliBin)
    const rest = process.argv.slice(3)
    const hasRoot = rest.some(arg => arg === '--projecthub-root' || arg.startsWith('--projecthub-root='))
    const finalArgs = hasRoot ? rest : ['--projecthub-root', root, ...rest]
    await run(cliBin, finalArgs, root)
  } else {
    throw new Error('Usage: node scripts/tauri.mjs <build|dev|candidate|release-live|portable|installer|cli|mcp>')
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
