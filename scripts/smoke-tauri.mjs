import {b2Scenario} from './smoke-b2.mjs'
import {b3Scenario} from './smoke-b3.mjs'
import {b4Scenario} from './smoke-b4.mjs'
import {v03Scenario} from './smoke-v03.mjs'
import {batchCScenario} from './smoke-batch-c.mjs'
import {batchDScenario} from './smoke-batch-d.mjs'
import {m1Scenario} from './smoke-m1.mjs'
import {m2Scenario} from './smoke-m2.mjs'
import {m3Scenario} from './smoke-m3.mjs'
import {m4Scenario} from './smoke-m4.mjs'
import {aiEvidenceScenario,startEvidenceStub} from './smoke-ai-evidence.mjs'
import {expectedSmokeSchemaVersion, fillLabelInPage, resolveEdgeDriver, resolveTauriDriver} from './lib/tauri-acceptance.mjs'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, readFile, writeFile, access } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

// 只接受公开场景，旧私有场景或拼错的参数应在启动桌面和创建测试库前失败。
const supportedOptions = new Set(['--native', '--u1', '--b2', '--b3', '--b4', '--v03', '--batch-c', '--batch-d', '--m1', '--m2', '--m3', '--m4', '--ai-evidence', '--full'])
for (const option of process.argv.slice(2)) {
  if (!supportedOptions.has(option)) throw new Error(`Unknown smoke option: ${option}`)
}
const native = process.argv.includes('--native')
const ui = process.argv.includes('--u1')
const b2 = process.argv.includes('--b2')
const b3 = process.argv.includes('--b3')
const b4 = process.argv.includes('--b4')
const v03 = process.argv.includes('--v03')
const batchC = process.argv.includes('--batch-c')
const batchD = process.argv.includes('--batch-d')
const m1 = process.argv.includes('--m1')
const m2 = process.argv.includes('--m2')
const m3 = process.argv.includes('--m3')
const m4 = process.argv.includes('--m4')
const aiEvidence = process.argv.includes('--ai-evidence')
if ([b2, b3, b4, v03, batchC, batchD, m1, m2, m3, m4, aiEvidence].filter(Boolean).length > 1) throw new Error('Choose only one smoke scenario')
if ((batchC || batchD || m1 || m2 || m3 || m4) && !process.env.PROJECT_HUB_TAURI_EXE) throw new Error('Batch C/D and M1/M2/M3/M4 scenarios require an explicit test executable')
const full = native || ui || process.argv.includes('--full')
let business
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tools = join(root, 'artifacts/tmp/tauri/tools')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
// B4 retains its unchanged v5 assertions and therefore defaults to the old candidate.
// PROJECT_HUB_TAURI_EXE can still select any archived B4 executable.
const candidateVersion = b4 ? '0.2.0' : version
const executable = resolve(process.env.PROJECT_HUB_TAURI_EXE ?? join(root, `release/tauri-v${candidateVersion}-candidate/ProjectHubTauri.exe`))
const pathVersion = /(?:^|[\\/])tauri-v(\d+\.\d+\.\d+)(?:-candidate)?[\\/]/.exec(executable)?.[1]
const expectedVersion = process.env.PROJECT_HUB_TAURI_EXPECTED_VERSION ?? pathVersion ?? (process.env.PROJECT_HUB_TAURI_EXE ? null : candidateVersion)
const driverPath = await resolveTauriDriver(root)
const edgePath = await resolveEdgeDriver(root)
for (const path of [executable, driverPath, edgePath]) await access(path)
const parent = join(root, 'artifacts/tmp/tauri/desktop')
await mkdir(parent, { recursive: true })
const directory = await mkdtemp(join(parent, '中文冒烟-'))
const data = join(directory, 'data')
const report = { passed: false, scenario: aiEvidence ? 'ai-evidence' : m4 ? 'm4' : m3 ? 'm3' : m2 ? 'm2' : m1 ? 'm1' : batchD ? 'batch-d' : batchC ? 'batch-c' : v03 ? 'v03' : b4 ? 'b4' : b3 ? 'b3' : b2 ? 'b2' : native ? 'native' : ui ? 'u1' : 'base', executable, executableSha256: createHash('sha256').update(await readFile(executable)).digest('hex'), repositoryVersion: version, expectedVersion, versionSource: expectedVersion ? 'selected candidate path or explicit expectation' : 'runtime (custom executable)', directory, testDataDirectory: data, checks: [], launchesMs: [], status: null }
const log = []
// 原生对话框依次等待窗口、输入框和按钮；外层必须覆盖所有阶段及清理时间。
const nativeDialogTimeout = 85000
const desktopApiTimeout = nativeDialogTimeout + 10000
async function unusedPort() {
  const server = createServer()
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept) })
  const port = server.address().port
  await new Promise(accept => server.close(accept))
  return port
}
const port = await unusedPort(), nativePort = await unusedPort()
const base = `http://127.0.0.1:${port}`
const evidenceStub = aiEvidence ? await startEvidenceStub() : null
const driver = spawn(driverPath, ['--port', String(port), '--native-port', String(nativePort), '--native-driver', edgePath], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: evidenceStub?.env })
driver.stdout.on('data', b => log.push(b.toString())); driver.stderr.on('data', b => log.push(b.toString()))
let spawnError, session
 driver.once('error', e => { spawnError = e })
const delay = ms => new Promise(accept => setTimeout(accept, ms))
async function request(method, path, body, timeout = 15000) {
  const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) })
  const result = await response.json()
  if (!response.ok || typeof result.value?.error === 'string') throw new Error(`${method} ${path}: ${JSON.stringify(result)}`)
  return result.value
}
async function until(action, timeout = 15000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { const result = await action(); if (result) return result } catch (error) { last = error }
    if (spawnError) throw spawnError
    if (driver.exitCode !== null) throw new Error(`Driver exited ${driver.exitCode}: ${log.join('')}`)
    await delay(150)
  }
  throw last ?? new Error('Timed out waiting for desktop state')
}
async function execute(script, args = []) { return request('POST', `/session/${session}/execute/sync`, { script, args }) }
async function api(namespace, method, input) {
  return request('POST', `/session/${session}/execute/async`, {
    script: `const done=arguments[arguments.length-1]; const [namespace,method,input]=arguments; window.projectHub[namespace][method](input).then(done,error=>done({transportError:String(error)}));`,
    args: [namespace, method, input ?? null],
  }, desktopApiTimeout + 5000)
}
function unwrap(result) { assert.equal(result?.ok, true, JSON.stringify(result)); return result.value }
const elementId = result => result['element-6066-11e4-a52e-4f735466cecf']
async function element(css) { return elementId(await request('POST', `/session/${session}/element`, { using: 'css selector', value: css })) }
async function clickText(selector, text) {
  const ids = await request('POST', `/session/${session}/elements`, { using: 'css selector', value: selector })
  for (const value of ids) {
    const id = elementId(value)
    if ((await request('GET', `/session/${session}/element/${id}/text`)).trim() === text) {
      await request('POST', `/session/${session}/element/${id}/click`, {}); return
    }
  }
  throw new Error(`Rendered control not found: ${text}`)
}
async function launch() {
  const start = performance.now()
  const result = await request('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: executable, args: [`--projecthub-root=${root}`, '--profile=test', `--test-data-dir=${data}`] } } } }, 90000)
  session = result.sessionId
  assert.ok(session, JSON.stringify(result))
  await request('POST', `/session/${session}/timeouts`, { script: desktopApiTimeout, implicit: 0, pageLoad: 30000 })
  await until(() => execute('return !!window.projectHub && !!document.querySelector("nav[aria-label=主导航]") && !document.querySelector("nav[aria-label=主导航] button").disabled'))
  report.launchesMs.push(Math.round(performance.now() - start))
  const status = unwrap(await api('system', 'getStatus'))
  const schemaVersion = expectedSmokeSchemaVersion(status.appVersion, report.scenario)
  assert.equal(status.runtime, 'tauri'); assert.equal(status.schemaVersion, schemaVersion, b4 ? 'B4 requires a v5 executable; use --v03 for schema 6' : 'Unexpected candidate schema')
  if (report.expectedVersion === null) report.expectedVersion = status.appVersion
  assert.equal(status.appVersion, report.expectedVersion); assert.equal(status.packaged, true)
  if (report.status) { assert.equal(status.appVersion, report.status.appVersion); assert.equal(status.schemaVersion, report.status.schemaVersion) }
  report.expectedSchemaVersion = schemaVersion
  assert.equal(resolve(status.databasePath), join(data, 'project-hub.sqlite'))
  report.status = status
}
async function fillLabel(label, text) {
  await fillLabelInPage(execute, label, text)
}
async function businessScenario() {
  await clickText('nav[aria-label="主导航"] button', '项目总览')
  await until(() => execute('return Array.from(document.querySelectorAll("button")).some(x=>x.textContent==="注册项目"&&!x.disabled)'))
  await clickText('button', '注册项目')
  const name='Tauri 隔离业务闭环'
  await fillLabel('项目名称（必填）', name)
  await clickText('button', '保存项目')
  const project=await until(async()=>unwrap(await api('projects','list')).find(p=>p.name===name))
  report.checks.push('Project created through rendered UI and Rust backend')
  const project_id=project.id
  const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
  const detail=()=>call('projects','detail',{project_id})
  const phase=await call('projects','savePhase',{project_id,request_id:randomUUID(),data:{name:'隔离验证阶段'}})
  const task=await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'实现与验收闭环',phase_id:phase.id,scope:'仅测试数据',acceptance:'实际通过'}})
  await call('projects','setMainline',{project_id,request_id:randomUUID(),expected_revision:(await detail()).project.revision,phase_id:phase.id,task_id:task.id,reason:'验证主线'})
  const key={project_id,task_id:task.id}
  const flow=()=>call('flow','detail',key)
  await call('projects','transitionTask',{...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,status:'IN_PROGRESS'})
  const requirement=await call('requirements','save',{project_id,request_id:randomUUID(),data:{title:'独立待转需求'}})
  const convert={project_id,requirement_id:requirement.id,request_id:randomUUID(),expected_revision:1,data:{title:'只转换一次'}}
  const converted=await call('requirements','convert',convert)
  assert.deepEqual(await call('requirements','convert',convert),converted)
  assert.deepEqual(await call('requirements','convert',{...convert,request_id:randomUUID(),data:{title:'不得覆盖'}}),converted)
  assert.equal((await detail()).tasks.length,2)
  report.checks.push('Phases, task transition, mainline and two levels of requirement conversion idempotency')
  const body=await call('flow','draft',key)
  assert.ok(body.includes('## 下一步建议'))
  const snapshot=await call('flow','saveSnapshot',{...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,body})
  const record={...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,execution:{actor:'自动化隔离检查',outcome:'SUCCESS',summary:'实现完成',state:'test-v1',snapshot_id:snapshot.id},verification:{method:'TEST',scope:'全部任务范围',state:'test-v1',passed:true,covers_scope:true,notes:'实际断言通过'},acceptance:{passed:true,notes:'隔离测试的模拟验收，不代表真实项目验收'}}
  const result=await call('flow','record',record)
  assert.deepEqual(await call('flow','record',record),result)
  const accepted=await flow()
  assert.equal(accepted.task.status,'ACCEPTED');assert.equal(accepted.executions.length,1)
  assert.equal(accepted.snapshots[0].body,body);assert.equal(accepted.verifications[0].passed,1)
  assert.equal(typeof accepted.acceptances[0].verification_ids,'string')
  assert.equal((await detail()).project.focus_task_id,null)
  report.checks.push('Immutable snapshot and atomic execution/verification/acceptance through real Rust IPC')
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return !document.querySelector("nav[aria-label=主导航] button").disabled'))
  if (b4) {
    await clickText('aside button',name)
    await until(()=>execute('return !!document.querySelector("[aria-label=项目导航]")'))
  } else {
    const index='details[aria-label="全部项目"]'
    await until(()=>execute('return !!document.querySelector(arguments[0])',[index]))
    await request('POST', '/session/'+session+'/element/'+await element(index+' > summary')+'/click', {})
    await clickText('article[aria-label="项目：'+name+'"] h3 button',name)
    await until(()=>execute('return document.querySelector("select[aria-label=切换当前项目]")?.value===arguments[0]&&document.querySelector("#content h1")?.textContent===arguments[1]&&!!document.querySelector("[aria-label=项目导航] button:not(:disabled)")',[project_id,name]))
  }
  await clickText('nav[aria-label="项目导航"] button','技术决策')
  await until(()=>execute('return Array.from(document.querySelectorAll("button")).some(x=>x.textContent==="新增技术决策")'))
  await clickText('button','新增技术决策')
  await fillLabel('决策标题（必填）','保留本地数据库')
  await fillLabel('决策结论（必填）','使用 SQLite')
  await fillLabel('决策理由（必填）','便于维护')
  await clickText('button','保存决策')
  const decision=await until(async()=> (await call('decisions','list',{project_id}))[0])
  await call('decisions','save',{project_id,request_id:randomUUID(),id:decision.id,expected_revision:decision.revision,data:{title:'保留本地数据库',conclusion:'使用一致性备份',rationale:'验证可恢复',task_id:task.id}})
  assert.equal((await call('decisions','detail',{project_id,decision_id:decision.id})).revisions.length,2)
  assert.equal((await call('data','git',{project_id})).kind,'UNBOUND')
  assert.ok((await call('data','recent')).length>0)
  report.checks.push('B1 created through rendered UI, revisions retained, Git degrades safely, recent activity loads')
  business={project_id,task_id:task.id,decision_id:decision.id}
}
async function nativeDialog(namespace,method,input,title,action,selection,existing=false) {
  const pending=existing ? null : api(namespace,method,input)
  let apiOutcome = existing ? "existing" : "pending"
  pending?.then(value => { apiOutcome = value }, error => { apiOutcome = String(error) })
  let helperError
  try {
    const args=['-NoProfile','-File',join(root,'scripts/tauri-native-dialog.ps1'),'-Executable',executable,'-DataDirectory',data,'-TitlePrefix',title,'-Action',action]
    if(selection)args.push('-Selection',selection)
    const {stdout}=await promisify(execFile)('pwsh.exe',args,{windowsHide:true,timeout:nativeDialogTimeout,maxBuffer:1024*1024})
    report.nativeDialogs??=[];report.nativeDialogs.push(JSON.parse(stdout.trim()))
  } catch(error) {helperError=error}
  if(helperError){ report.nativeFailure={title,action,apiOutcome}; throw helperError }
  return existing ? null : unwrap(await pending)
}
async function checkClipboard(key, expectedFile, copy = async()=>assert.equal(unwrap(await api('flow', 'copySnapshot', key)), null)) {
  const helper = spawn('pwsh.exe', ['-NoProfile', '-STA', '-File', join(root, 'scripts/tauri-native-clipboard.ps1'), '-ExpectedFile', expectedFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })
  let stderr = '', outcome
  let acceptReady, rejectReady
  const ready = new Promise((accept, reject) => { acceptReady = accept; rejectReady = reject })
  const lines = createInterface({ input: helper.stdout })
  lines.on('line', line => {
    try {
      const value = JSON.parse(line)
      if (value.ready) acceptReady()
      else outcome = value
    } catch (error) { rejectReady(error) }
  })
  helper.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
  const done = new Promise((accept, reject) => {
    helper.once('error', reject)
    helper.once('close', code => code === 0 ? accept(outcome) : reject(new Error('Native clipboard helper failed: ' + stderr)))
  })
  done.catch(rejectReady)
  try {
    await ready
    await copy()
    report.clipboard = await done
    assert.equal(report.clipboard?.passed, true)
    assert.equal(report.clipboard?.restored, true)
    report.checks.push('Native clipboard matches the exact saved text; original clipboard restored')
  } finally { await done.finally(() => lines.close()) }
}
async function nativeScenario(note) {
  const backupBase=join(directory,'native-backups');await mkdir(backupBase,{recursive:true})
  assert.equal(await nativeDialog('projects','chooseDirectory',undefined,'选择项目目录','cancel'),null)
  const projectDirectory=join(directory,'原生选择 项目目录');await mkdir(projectDirectory)
  const selected=await nativeDialog('projects','chooseDirectory',undefined,'选择项目目录','choose',projectDirectory)
  assert.equal(resolve(selected.replace(/^\\\\\?\\/,'')),projectDirectory)
  assert.equal(await nativeDialog('data','chooseRestore',undefined,'选择包含 manifest.json','cancel'),null)
  assert.equal(await nativeDialog('data','backup',undefined,'选择备份保存位置','cancel'),null)
  const backup=await nativeDialog('data','backup',undefined,'选择备份保存位置','choose',backupBase)
  report.nativeBackup=backup
  assert.equal(backup.manifest.format,1);assert.equal(backup.manifest.schema_version,report.status.schemaVersion)
  const key={project_id:business.project_id,task_id:business.task_id}
  const saved=unwrap(await api('flow','detail',key)).snapshots[0]
  assert.equal(await nativeDialog('flow','exportSnapshot',{...key,snapshot_id:saved.id},'导出已保存交接快照','cancel'),false)
  const exported=join(directory,'native-handoff.md')
  assert.equal(await nativeDialog('flow','exportSnapshot',{...key,snapshot_id:saved.id},'导出已保存交接快照','choose',exported),true)
  assert.equal(await readFile(exported,'utf8'),saved.body)
  await checkClipboard({...key,snapshot_id:saved.id},exported)
  unwrap(await api('settings','setStartupNote',{note:'恢复前的新值'}))
  const preview=await nativeDialog('data','chooseRestore',undefined,'选择包含 manifest.json','choose',backup.directory)
  assert.equal(await nativeDialog('data','restore',{token:preview.token,confirmed:true},'确认恢复备份','cancel'),null)
  assert.equal(unwrap(await api('settings','getStartupNote')),'恢复前的新值')
  const restored=await nativeDialog('data','restore',{token:preview.token,confirmed:true},'确认恢复备份','confirm')
  report.nativeRestore=restored
  assert.ok(restored.recovery_directory)
  assert.equal(unwrap(await api('settings','getStartupNote')),note)
  assert.equal(unwrap(await api('flow','detail',key)).task.status,'ACCEPTED')
  report.checks.push('Real native choose/cancel/export/backup/restore confirmation and Rust data replacement')
}
async function selectValue(label,value) {
  const id=await element('select[aria-label="'+label+'"] option[value="'+value+'"]')
  await request('POST','/session/'+session+'/element/'+id+'/click',{})
  await until(()=>execute('return document.querySelector(arguments[0])?.value===arguments[1]', ['select[aria-label="'+label+'"]',value]))
}
async function checkLabel(label) {
  const value=await execute('return Array.from(document.querySelectorAll("label")).find(x=>Array.from(x.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()===arguments[0])?.querySelector("input[type=checkbox]")', [label])
  assert.ok(value,'Missing checkbox: '+label)
  await request('POST','/session/'+session+'/element/'+elementId(value)+'/click',{})
}
async function uiScenario() {
  const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
  const project_id=business.project_id
  const projectNav='nav[aria-label="项目导航"] button',taskNav='nav[aria-label="任务详情导航"] button'
  await execute('window.__uiErrors=[];window.addEventListener("error",e=>window.__uiErrors.push(e.message));window.addEventListener("unhandledrejection",e=>window.__uiErrors.push(String(e.reason)))')
  assert.equal(await execute('return document.querySelectorAll("nav[aria-label=主导航] button").length'),4)
  await clickText(projectNav,'概览')
  assert.equal(await execute('return !!document.querySelector("[aria-label=项目任务],[aria-label=需求池],[aria-label=操作历史]")'),false)
  report.checks.push('U1: global/project navigation separated; overview contains summaries instead of full lists')
  // Real Rust-backed fixtures; no mocked success responses.
  let lastTask
  for(let i=0;i<12;i++) lastTask=await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'U1 返回位置任务 '+i,description:'多行描述与长文本 '.repeat(80),scope:'仅测试目录',acceptance:'返回后保留筛选与位置'}})
  const resultTask=await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'U1 分步结果登记',scope:'仅测试目录',acceptance:'分开登记执行、验证和验收'}})
  const resultKey={project_id,task_id:resultTask.id}
  await call('projects','transitionTask',{...resultKey,request_id:randomUUID(),expected_revision:1,status:'IN_PROGRESS'})
  await request('POST','/session/'+session+'/element/'+await element('button[aria-label=刷新]')+'/click',{})
  await until(()=>execute('return !!document.querySelector("[aria-label=项目导航]")'))
  await clickText(projectNav,'阶段与任务')
  await selectValue('筛选任务状态','PLANNED');await selectValue('筛选任务阶段','NONE')
  const phaseOpen=await execute('return document.querySelector("details[data-phase-id=NONE]").open')
  assert.equal(phaseOpen,true)
  await execute('window.scrollTo(0,document.documentElement.scrollHeight)')
  await delay(200)
  const row='#task-'+lastTask.id
  // Scroll the chosen row into view before measuring the position to be restored.
  await execute('document.querySelector(arguments[0]).scrollIntoView({block:"center"})',[row])
  await delay(150)
  const before=await execute('return window.scrollY')
  await clickText(row+' button','查看任务详情')
  await until(()=>execute('return !!document.querySelector("[aria-label=任务要求]")'))
  assert.equal(await execute('return document.querySelectorAll("nav[aria-label=任务详情导航] button").length'),4)
  await clickText('button','返回列表')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选任务阶段]")'))
  await delay(200)
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选任务阶段]").value'),'NONE')
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选任务状态]").value'),'PLANNED')
  const returned=await execute('return window.scrollY')
  assert.ok(Math.abs(returned-before)<5,'Return scroll changed: '+before+' -> '+returned)
  assert.equal(await execute('return [...document.querySelectorAll("[role=status]")].some(n=>n.textContent.trim()==="已保存")'),false)
  await clickText(row+' button','编辑任务')
  await fillLabel('任务标题（必填）','这段修改不应被静默丢弃')
  await clickText('button','取消编辑（不保存）')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','继续编辑')
  assert.equal(await execute('return Array.from(document.querySelectorAll("label")).find(x=>Array.from(x.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()==="任务标题（必填）").querySelector("input").value'),'这段修改不应被静默丢弃')
  await clickText('button','取消编辑（不保存）');await clickText('button','放弃未保存内容')
  assert.equal((await call('projects','detail',{project_id})).tasks.find(t=>t.id===lastTask.id).title,'U1 返回位置任务 11')
  report.checks.push('U1: compact stages, unassigned/status filters, edit cancellation and exact return scroll preserved; return does not claim saving')
  await clickText(row+' button','查看任务详情')
  await until(()=>execute('return !!document.querySelector("[aria-label=任务要求]")'))
  await clickText(taskNav,'交接快照');await clickText('button','生成最新交接草稿')
  await until(()=>execute('return !!document.querySelector("textarea")'))
  await clickText('button','返回列表');await clickText('button','继续编辑')
  await clickText('button','生成最新交接草稿');await clickText('button','继续编辑')
  await clickText('button','保存快照')
  await until(async()=> (await call('flow','detail',{project_id,task_id:lastTask.id})).snapshots.length===1)
  await until(()=>execute('return document.body.innerText.includes("快照已保存；可复制或导出。")'))
  await clickText('button','返回列表')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选任务状态]")'))
  assert.equal(await execute('return document.body.innerText.includes("有未保存的输入")'),false)
  report.checks.push('U1: unsaved generated snapshot protected on return/regeneration; saved snapshot returns without a false dirty prompt')
  await selectValue('筛选任务状态','ALL')
  await clickText('#task-'+resultTask.id+' button','查看任务详情')
  await until(()=>execute('return !!document.querySelector("[aria-label=任务要求]")'))
  await clickText(taskNav,'执行与验收')
  await selectValue('登记目的','verification')
  await fillLabel('验证范围（必填）','跨登记目的的未保存输入')
  await selectValue('登记目的','execution')
  await clickText('button','返回列表')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','继续编辑')
  assert.equal(await execute('return Array.from(document.querySelectorAll("button")).find(x=>x.textContent==="保存结果记录").disabled'),true)
  await selectValue('登记目的','verification')
  assert.equal(await execute('return Array.from(document.querySelectorAll("label")).find(x=>Array.from(x.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()==="验证范围（必填）").querySelector("textarea").value'),'跨登记目的的未保存输入')
  await fillLabel('验证范围（必填）','')
  await selectValue('登记目的','execution')
  assert.equal(await execute('return Array.from(document.querySelectorAll("button")).find(x=>x.textContent==="保存结果记录").disabled'),false,'Clearing hidden input must unblock saving')
  await fillLabel('执行者或工具（必填）','U1 实际 UI 登记')
  await clickText(taskNav,'任务要求');await clickText(taskNav,'执行与验收')
  assert.equal(await execute('return Array.from(document.querySelectorAll("label")).find(x=>Array.from(x.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()==="执行者或工具（必填）").querySelector("input").value'),'U1 实际 UI 登记')
  await selectValue('执行结果（必选）','SUCCESS')
  await fillLabel('结果摘要（必填）','分步提交执行结果');await fillLabel('代码或文档状态（必填）','u1-test-v1')
  await clickText('button','保存结果记录')
  await until(async()=> (await call('flow','detail',resultKey)).task.status==='IMPLEMENTED')
  await until(()=>execute('return document.body.innerText.includes("结果与状态已保存")'))
  await selectValue('登记目的','verification')
  assert.equal(await execute('return document.body.innerText.includes("执行者或工具（必填）")'),false)
  await fillLabel('验证范围（必填）','本测试任务全部范围');await selectValue('验证结论（必选）','PASS')
  await checkLabel('此验证覆盖本次任务的全部验收范围');await fillLabel('实际观察与验证说明（必填）','通过真实 UI 保存，Rust 状态推进已核对')
  await clickText('button','保存结果记录')
  await until(async()=> (await call('flow','detail',resultKey)).task.status==='VERIFIED')
  await until(()=>execute('return document.querySelector("select[aria-label=登记目的]").value==="execution"'))
  await selectValue('登记目的','acceptance');await selectValue('人工验收决定（必选）','PASS')
  await fillLabel('验收依据或不通过原因（必填）','隔离测试验收，不代表真实项目验收')
  await clickText('button','保存结果记录')
  const accepted=await until(async()=>{const value=await call('flow','detail',resultKey);return value.task.status==='ACCEPTED'?value:null})
  assert.equal(accepted.executions.length,1);assert.equal(accepted.verifications.length,1);assert.equal(accepted.acceptances.length,1)
  await until(()=>execute('return document.querySelector("select[aria-label=登记目的]").value==="execution"'))
  await clickText(taskNav,'历史记录')
  assert.equal(await execute('return !!document.querySelector("[aria-label=任务历史]")'),true)
  report.checks.push('U1: task tabs preserve inputs; real UI execution -> verification -> acceptance keeps one execution and one set of evidence')
  async function capture(name){const shot=await request('GET','/session/'+session+'/screenshot');await writeFile(join(directory,name+'.png'),Buffer.from(shot,'base64'))}
  await clickText(taskNav,'任务要求');await capture('u1-task-desktop')
  await request('POST','/session/'+session+'/window/rect',{width:760,height:900})
  await delay(300)
  assert.equal(await execute('return document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'),true,'Narrow task view overflows horizontally')
  await execute('document.documentElement.style.zoom="1.25"');await delay(250)
  assert.equal(await execute('return document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'),true,'125% scaled task view overflows horizontally')
  await capture('u1-task-narrow-125')
  await execute('document.documentElement.style.zoom=""')
  await request('POST','/session/'+session+'/window/rect',{width:1280,height:900})
  await clickText('button','返回列表')
  const combo=await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'U1 组合登记',scope:'仅测试目录',acceptance:'原子提交执行验证验收'}})
  const comboKey={project_id,task_id:combo.id}
  await call('projects','transitionTask',{...comboKey,request_id:randomUUID(),expected_revision:1,status:'IN_PROGRESS'})
  await request('POST','/session/'+session+'/element/'+await element('button[aria-label=刷新]')+'/click',{})
  await until(()=>execute('return !!document.querySelector(arguments[0])',['#task-'+combo.id]))
  await clickText('#task-'+combo.id+' button','查看任务详情')
  await until(()=>execute('return !!document.querySelector("[aria-label=任务要求]")'))
  await clickText(taskNav,'执行与验收');await selectValue('登记目的','combined')
  await fillLabel('执行者或工具（必填）','U1 组合检查');await selectValue('执行结果（必选）','SUCCESS')
  await fillLabel('结果摘要（必填）','一次提交三类记录');await fillLabel('代码或文档状态（必填）','u1-combined')
  await checkLabel('本次登记实际验证');await checkLabel('本人现在作出人工验收决定')
  await fillLabel('验证范围（必填）','整个测试任务');await selectValue('验证结论（必选）','PASS')
  await checkLabel('此验证覆盖本次任务的全部验收范围');await fillLabel('实际观察与验证说明（必填）','已核对表单和实际数据库')
  await selectValue('人工验收决定（必选）','PASS');await fillLabel('验收依据或不通过原因（必填）','隔离测试，不是真实项目验收')
  await clickText('button','保存结果记录')
  const comboFlow=await until(async()=>{const value=await call('flow','detail',comboKey);return value.task.status==='ACCEPTED'?value:null})
  assert.equal(comboFlow.executions.length,1);assert.equal(comboFlow.verifications.length,1);assert.equal(comboFlow.acceptances.length,1)
  await until(()=>execute('return document.querySelector("select[aria-label=登记目的]").value==="execution"'))
  await clickText('button','返回列表')
  report.checks.push('U1: hidden cross-purpose inputs are guarded and cannot be silently dropped on save; combined UI submission remains atomic')
  await clickText(projectNav,'需求池');await selectValue('筛选需求状态','NEW');await clickText(projectNav,'技术决策');await clickText(projectNav,'需求池')
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'NEW')
  await clickText(projectNav,'资料与 Git');assert.equal(await execute('return !!document.querySelector("[aria-label=项目资料]")'),true)
  await clickText(projectNav,'概览');await capture('u1-project-overview')
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'))
  await selectValue('项目状态','ACTIVE');await selectValue('排序','priority')
  await clickText('aside button','Tauri 隔离业务闭环');await until(()=>execute('return !!document.querySelector("[aria-label=项目导航]")'))
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return !!document.querySelector("select[aria-label=排序]")'))
  assert.equal(await execute('return document.querySelector("select[aria-label=排序]").value'),'priority')
  // Deliberate read failure only; all success paths above used genuine Rust IPC.
  await execute('window.__originalList=window.projectHub.projects.list;window.projectHub.projects.list=()=>Promise.reject(new Error("U1 读取故障注入"))')
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return document.body.innerText.includes("U1 读取故障注入")'))
  assert.equal(await execute('return document.body.innerText.includes("还没有项目")'),false)
  await execute('window.projectHub.projects.list=window.__originalList;delete window.__originalList')
  await clickText('button','重试读取')
  await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'))
  assert.deepEqual(await execute('return window.__uiErrors'),[])
  report.checks.push('U1: project/requirement filters retained, read errors not shown as empty projects, retry works; 760px/125% layout and UI errors checked')
  report.uiEvidence=['u1-task-desktop.png','u1-task-narrow-125.png','u1-project-overview.png']
}

async function closeSession() { if (session) { const id = session; session = undefined; await request('DELETE', `/session/${id}`, undefined, 15000) } }
try {
  await until(() => request('GET', '/status', undefined, 1500), 15000)
  await launch()
  report.checks.push('Real Tauri runtime and isolated Chinese database path')
  if (aiEvidence) {
    const capture = async name => writeFile(join(directory,`${name}.png`), Buffer.from(await request('GET', `/session/${session}/screenshot`), 'base64'))
    await aiEvidenceScenario({api,unwrap,execute,until,clickText,selectValue,fillLabel,checkLabel,capture,report,stub:evidenceStub})
  } else if (m1 || m2 || m3 || m4) {
    const resize = (width,height) => request('POST', `/session/${session}/window/rect`, {width,height})
    const capture = async name => writeFile(join(directory,`${name}.png`), Buffer.from(await request('GET', `/session/${session}/screenshot`), 'base64'))
    const context={api,unwrap,execute,until,clickText,selectValue,fillLabel,checkLabel,resize,capture,report}
    await (m4?m4Scenario:m3?m3Scenario:m2?m2Scenario:m1Scenario)(context)
  } else if (batchD) {
    assert.equal(report.status.packaged,true)
    await batchDScenario({api,unwrap,execute,until,clickText,checkLabel,selectValue,closeSession,launch,nativeDialog,directory,report})
  } else if (batchC) {
    assert.equal(report.status.packaged,true)
    await batchCScenario({api,unwrap,execute,until,clickText,fillLabel,checkLabel,selectValue,closeSession,launch,report})
  } else if (v03) {
    await v03Scenario({execute,request,api,unwrap,until,clickText,selectValue,fillLabel,checkLabel,element,closeSession,launch,nativeDialog,checkClipboard,directory,data,report,getSession:()=>session})
  } else if (b4) {
    const context={execute,request,api,unwrap,until,clickText,selectValue,fillLabel,checkLabel,element,delay,closeSession,launch,checkClipboard,directory,report,getSession:()=>session}
    await b2Scenario(context)
    await b3Scenario(context)
    await businessScenario()
    await b4Scenario({...context,business,nativeScenario})
  } else if (b3) {
    await b3Scenario({execute,request,api,unwrap,until,clickText,selectValue,closeSession,launch,checkClipboard,directory,report,getSession:()=>session})
  } else if (b2) {
    await b2Scenario({execute,request,api,unwrap,until,clickText,selectValue,fillLabel,element,delay,closeSession,launch,directory,report,getSession:()=>session})
  } else {
  // Discover controls from the actual rendered page; do not install a mocked API.
  report.navigation = await execute('return Array.from(document.querySelectorAll("nav[aria-label=主导航] button")).map(x=>x.textContent.trim())')
  await clickText('nav[aria-label="主导航"] button', '系统信息')
  await until(() => execute('return !!document.querySelector("#startup-note") && !document.querySelector("#startup-note").disabled'))
  const note = `中文重启持久化 ${new Date().toISOString()}`
  // 系统信息的 label 通过 htmlFor 关联，不能使用嵌套 label 定位。
  await execute('const el=document.getElementById("startup-note");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,arguments[0]);el.dispatchEvent(new Event("input",{bubbles:true}))', [note])
  await clickText('button', '保存检查文字')
  await until(async () => unwrap(await api('settings', 'getStartupNote')) === note)
  await until(() => execute('return [...document.querySelectorAll("[role=status]")].some(el=>el.textContent.includes("已保存到 SQLite"))'))
  report.checks.push('Rendered UI saves through real Rust IPC')
  for (const bad of [{ note: '🙂'.repeat(501) }, { note: 42 }, { note, sql: 'DROP TABLE app_settings' }]) {
    const result = await api('settings', 'setStartupNote', bad)
    assert.equal(result.ok, false); assert.equal(result.error.code, 'INVALID_INPUT')
    assert.equal(unwrap(await api('settings', 'getStartupNote')), note)
  }
  report.checks.push('Rust rejects invalid input and preserves existing value')
  const pending = await api('projects', 'list')
  if (pending.ok) assert.ok(Array.isArray(pending.value))
  else { assert.equal(pending.error.code, 'BUSINESS_RULE'); assert.equal(full, false, 'Full business migration is not connected') }
  if (full) await businessScenario()
  if (native) await nativeScenario(note)
  if (ui) await uiScenario()
  const shot = await request('GET', `/session/${session}/screenshot`)
  await writeFile(join(directory, 'system.png'), Buffer.from(shot, 'base64'))
  await closeSession()
  await launch()
  assert.equal(unwrap(await api('settings', 'getStartupNote')), note)
  report.checks.push('Close/restart preserves value in the same isolated database')
  if (business) {
    assert.equal(unwrap(await api('flow','detail',{project_id:business.project_id,task_id:business.task_id})).task.status,'ACCEPTED')
    assert.equal(unwrap(await api('decisions','detail',{project_id:business.project_id,decision_id:business.decision_id})).revisions.length,2)
    report.checks.push('Accepted task and B1 revision history survive desktop restart')
  }
  }
  report.passed = true
} catch (error) {
  report.error = error.stack ?? String(error)
  if(session){try{await writeFile(join(directory,m4?'m4-failure.png':m3?'m3-failure.png':m2?'m2-failure.png':m1?'m1-failure.png':v03?'v03-failure.png':b4?'b4-failure.png':b3?'b3-failure.png':b2?'b2-failure.png':'u1-failure.png'),Buffer.from(await request('GET','/session/'+session+'/screenshot'),'base64'));report.uiFailureText=(await execute('return document.body.innerText')).slice(-5000)}catch{}}
  process.exitCode = 1
} finally {
  try { await closeSession() } catch (error) { report.cleanupError = String(error); report.passed = false; process.exitCode = 1 }
  if (driver.exitCode === null) driver.kill()
  await evidenceStub?.close()
  await writeFile(join(directory, 'driver.log'), log.join(''))
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}
