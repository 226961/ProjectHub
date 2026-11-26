import { spawn } from 'node:child_process'
import { copyFile, mkdir, access, readFile } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mode = process.argv[2]
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const executable = join(root, `release/tauri-v${version}-candidate/ProjectHubTauri.exe`)
async function run(command, args, cwd = root) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code, signal) => code === 0 ? resolveRun() : reject(new Error(`${command} exited ${code ?? signal}`)))
  })
}
try {
  if (mode === 'build') {
    await run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'])
    const { build } = await import('vite')
    await build({ configFile: join(root, 'vite.config.ts') })
    await run('cargo', ['build', '--locked', '--release', '--features', 'custom-protocol'], join(root, 'src-tauri'))
    await mkdir(dirname(executable), { recursive: true })
    await copyFile(join(root, 'artifacts/tmp/tauri/target/release/ProjectHubTauri.exe'), executable)
    console.log(`Candidate only (official launcher unchanged): ${executable}`)
  } else if (mode === 'dev') {
    const { createServer } = await import('vite')
    const server = await createServer({ configFile: join(root, 'vite.config.ts') })
    await server.listen()
    try { await run('cargo', ['run', '--locked', '--', '--projecthub-root', root, '--profile', 'dev'], join(root, 'src-tauri')) }
    finally { await server.close() }
  } else if (mode === 'portable') {
    const {createPortablePackage} = await import('./lib/portable-package.mjs')
    console.log(JSON.stringify(await createPortablePackage(root), null, 2))
  } else if (mode === 'candidate') {
    await access(executable)
    await run(executable, ['--projecthub-root', root, '--profile', 'candidate'])
  } else {
    throw new Error('Usage: node scripts/tauri.mjs <build|dev|candidate|portable>')
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
