import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, access, readFile, writeFile } from 'node:fs/promises'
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
const liveExecutable = join(liveDir, 'ProjectHubTauri.exe')
const liveCli = join(liveDir, 'projecthub-cli.exe')

async function run(command, args, cwd = root) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code, signal) => code === 0 ? resolveRun() : reject(new Error(`${command} exited ${code ?? signal}`)))
  })
}

/** 检查是否已有正在占用当前目录 live 库的 ProjectHubTauri 进程，避免运行中替换文件。 */
async function ensureLiveNotRunning() {
  if (process.platform !== 'win32') return
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='ProjectHubTauri.exe'\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 10000 },
  )
  const raw = stdout.trim()
  if (!raw) return
  const list = Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [JSON.parse(raw)]
  const rootLower = root.toLowerCase()
  const conflicts = list.filter(item => {
    const cmd = String(item?.CommandLine ?? '').toLowerCase()
    return cmd.includes('--profile live') && cmd.includes(rootLower)
  })
  if (conflicts.length > 0) {
    throw new Error(`检测到当前目录的正式版正在运行（PID: ${conflicts.map(c => c.ProcessId).join(', ')}），请先正常退出后再升级正式版。`)
  }
}

/** 升级正式版前自动备份现有 live 库（含 WAL/SHM/journal）并留存旧版 EXE 副本。 */
async function promoteCandidateToLive() {
  await access(executable)
  await ensureLiveNotRunning()
  const stamp = new Date().toISOString().replaceAll(':', '').replace(/\.\d+Z$/, 'Z').replace('T', '-')
  const backupRoot = join(root, `data/backups/release-v${version}-${stamp}`)
  const liveDbDir = join(root, 'data/tauri/live')
  const liveDb = join(liveDbDir, 'project-hub.sqlite')
  let backedUpDb = false
  if (existsSync(liveDb)) {
    const cliForBackup = existsSync(candidateCli) ? candidateCli : liveCli
    if (!existsSync(cliForBackup)) {
      throw new Error('缺少可用于一致性备份的 projecthub-cli.exe，请先执行 npm run build。')
    }
    await mkdir(backupRoot, { recursive: true })
    const backupFile = join(backupRoot, 'project-hub.sqlite')
    const { stdout } = await execFileAsync(
      cliForBackup,
      [
        '--projecthub-root',
        root,
        '--profile',
        'live',
        'system:snapshot',
        JSON.stringify({ target: backupFile }),
      ],
      { windowsHide: true, timeout: 60000 },
    )
    const parsed = JSON.parse(stdout.trim())
    if (!parsed?.ok) {
      throw new Error(`升级前一致性备份失败：${parsed?.error?.message ?? stdout}`)
    }
    backedUpDb = true
  }
  let archivedExe = null
  if (existsSync(liveExecutable)) {
    const prevDir = join(root, `release/rollback/tauri-v${version}-${stamp}`)
    await mkdir(prevDir, { recursive: true })
    archivedExe = join(prevDir, 'ProjectHubTauri.exe')
    await copyFile(liveExecutable, archivedExe)
  }
  await mkdir(liveDir, { recursive: true })
  await copyFile(executable, liveExecutable)
  if (existsSync(candidateCli)) {
    await copyFile(candidateCli, liveCli)
  }
  const sha256 = createHash('sha256').update(await readFile(liveExecutable)).digest('hex')
  const launcherText = [
    '@echo off',
    'setlocal',
    `set "PROJECTHUB_EXE=%~dp0release\\tauri-v${version}\\ProjectHubTauri.exe"`,
    'if not exist "%PROJECTHUB_EXE%" (',
    '  echo ERROR: The official Tauri package is missing.',
    '  echo Expected: "%PROJECTHUB_EXE%"',
    '  echo Run "npm run build" and "npm run release:live" first, or extract the portable release archive.',
    '  echo No historical or development version will be launched.',
    '  exit /b 1',
    ')',
    'start "" "%PROJECTHUB_EXE%" --projecthub-root "%~dp0." --profile live',
    'if errorlevel 1 exit /b 1',
    'exit /b 0',
    '',
  ].join('\r\n')
  await writeFile(join(root, '启动 ProjectHub.cmd'), launcherText, 'utf8')
  console.log(JSON.stringify({
    promoted: true,
    version,
    liveExecutable,
    liveCli: existsSync(liveCli) ? liveCli : null,
    sha256,
    databaseBackup: backedUpDb ? backupRoot : null,
    previousExecutableBackup: archivedExe,
  }, null, 2))
}

try {
  if (mode === 'build') {
    await run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'])
    const { build } = await import('vite')
    await build({ configFile: join(root, 'vite.config.ts') })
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
  } else if (mode === 'candidate') {
    await access(executable)
    await run(executable, ['--projecthub-root', root, '--profile', 'candidate'])
  } else if (mode === 'release-live') {
    await promoteCandidateToLive()
  } else if (mode === 'mcp') {
    await access(candidateMcp)
    const rest = process.argv.slice(3)
    const hasRoot = rest.some(arg => arg === '--projecthub-root' || arg.startsWith('--projecthub-root='))
    const finalArgs = hasRoot ? rest : ['--projecthub-root', root, ...rest]
    await run(candidateMcp, finalArgs, root)
  } else if (mode === 'cli') {
    const cliBin = existsSync(liveCli) ? liveCli : existsSync(candidateCli) ? candidateCli : join(root, 'artifacts/tmp/tauri/target/release/projecthub-cli.exe')
    await access(cliBin)
    const rest = process.argv.slice(3)
    const hasRoot = rest.some(arg => arg === '--projecthub-root' || arg.startsWith('--projecthub-root='))
    const finalArgs = hasRoot ? rest : ['--projecthub-root', root, ...rest]
    await run(cliBin, finalArgs, root)
  } else {
    throw new Error('Usage: node scripts/tauri.mjs <build|dev|candidate|release-live|portable|cli|mcp>')
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
