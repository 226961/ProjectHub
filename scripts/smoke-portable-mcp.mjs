// 在新目录解压候选 ZIP，用真实桌面端和官方 SDK 验证包内 MCP。
import assert from 'node:assert/strict'
import {spawn, execFile} from 'node:child_process'
import {randomUUID, createHash} from 'node:crypto'
import {copyFile, mkdir, mkdtemp, readFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {join, resolve} from 'node:path'
import {promisify} from 'node:util'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {resolveEdgeDriver, resolveTauriDriver} from './lib/tauri-acceptance.mjs'

const zip = process.argv[2] && resolve(process.argv[2])
if (!zip) throw new Error('请显式指定候选 ZIP 绝对路径')
const repo = process.cwd()
const parent = join(repo, 'artifacts/tmp/tauri')
await mkdir(parent, {recursive:true})
const directory = await mkdtemp(join(parent, 'portable-mcp-'))
await promisify(execFile)('pwsh.exe', ['-NoProfile','-NonInteractive','-Command',
  '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:PH_ZIP,$env:PH_DEST)'],
  {env:{...process.env,PH_ZIP:zip,PH_DEST:directory},windowsHide:true})
const root = join(directory, 'ProjectHub')
const info = JSON.parse(await readFile(join(root, 'release-info.json'), 'utf8'))
const exe = join(root, `release/tauri-v${info.appVersion}/ProjectHubTauri.exe`)
const mcp = join(root, `release/tauri-v${info.appVersion}/projecthub-mcp.exe`)
const oldExe = process.argv[3] && resolve(process.argv[3])
const digest = b => createHash('sha256').update(b).digest('hex')
for (const file of info.files) {
  const bytes = await readFile(join(root,file.path))
  assert.equal(bytes.length,file.bytes,file.path)
  assert.equal(digest(bytes),file.sha256,file.path)
}
const portServer = createServer()
await new Promise((ok,fail)=>portServer.once('error',fail).listen(0,'127.0.0.1',ok))
const port = portServer.address().port
await new Promise(ok=>portServer.close(ok))
const driverPath = await resolveTauriDriver(repo)
const edgePath = await resolveEdgeDriver(repo)
const nativeServer = createServer()
await new Promise((ok,fail)=>nativeServer.once('error',fail).listen(0,'127.0.0.1',ok))
const nativePort = nativeServer.address().port
await new Promise(ok=>nativeServer.close(ok))
const driver = spawn(driverPath,['--port',String(port),'--native-port',String(nativePort),'--native-driver',edgePath],{cwd:repo,windowsHide:true,stdio:'ignore'})
const base = `http://127.0.0.1:${port}`
let session
const clients=[]
async function request(method,path,body) {
  const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(90000)})
  const result=await response.json()
  if (!response.ok || typeof result.value?.error === 'string') throw new Error(JSON.stringify(result))
  return result.value
}
async function waitFor(action,timeout=30000) {
  const deadline=Date.now()+timeout
  let error
  while(Date.now()<deadline){try{const result=await action();if(result)return result}catch(e){error=e}await new Promise(ok=>setTimeout(ok,150))}
  throw error ?? new Error('等待桌面端超时')
}
async function api(namespace,method,input) {
  const result=await request('POST',`/session/${session}/execute/async`,{script:'const done=arguments[arguments.length-1];const [ns,method,input]=arguments;window.projectHub[ns][method](input).then(done,e=>done({transportError:String(e)}));',args:[namespace,method,input??null]})
  assert.equal(result?.ok,true,JSON.stringify(result))
  return result.value
}
async function connect(writable=false) {
  const transport=new StdioClientTransport({command:mcp,args:['--projecthub-root',root,'--profile','live',...(writable?['--allow-write']:[])],stderr:'pipe'})
  const client=new Client({name:'projecthub-portable-smoke',version:'1.0.0'})
  clients.push(client)
  await client.connect(transport)
  assert.equal(client.getServerVersion()?.version,info.appVersion,'包内 MCP 版本与清单不一致')
  return client
}
function content(result) { assert.equal(result.isError,false,JSON.stringify(result));return JSON.parse(result.content[0].text) }
try {
  await waitFor(()=>request('GET','/status'))
  async function launch(application) {
    const result=await request('POST','/session',{capabilities:{alwaysMatch:{'tauri:options':{application,args:[`--projecthub-root=${root}`,'--profile=live']}}}})
    session=result.sessionId
    assert.ok(session)
    await request('POST',`/session/${session}/timeouts`,{script:60000,implicit:0,pageLoad:30000})
    await waitFor(()=>request('POST',`/session/${session}/execute/sync`,{script:'return !!window.projectHub && !!document.querySelector("nav[aria-label=主导航]") && !document.querySelector("nav[aria-label=主导航] button").disabled',args:[]}))
  }
  let previousProject
  if(oldExe) {
    const oldDir=join(root,'release/tauri-v1.1.0')
    await mkdir(oldDir)
    const oldCopy=join(oldDir,'ProjectHubTauri.exe')
    await copyFile(oldExe,oldCopy)
    await launch(oldCopy)
    const before=await api('system','getStatus')
    assert.equal(before.appVersion,'1.1.0')
    assert.equal(before.schemaVersion,info.schemaVersion)
    assert.equal(resolve(before.databasePath),resolve(root,'data/tauri/live/project-hub.sqlite'))
    previousProject=await api('projects','saveProject',{request_id:randomUUID(),data:{name:'1.1.0 升级隔离数据'}})
    await request('DELETE',`/session/${session}`)
    session=undefined
  }
  await launch(exe)
  const status=await api('system','getStatus')
  assert.equal(status.appVersion,info.appVersion)
  assert.equal(status.schemaVersion,info.schemaVersion)
  assert.equal(resolve(status.databasePath),resolve(root,'data/tauri/live/project-hub.sqlite'))
  if(previousProject) {
    const projects=await api('projects','list')
    assert.ok(projects.some(p=>p.id===previousProject.id && p.name==='1.1.0 升级隔离数据'))
  }
  const project=await api('projects','saveProject',{request_id:randomUUID(),data:{name:'MCP 便携包隔离验证'}})
  const key={project_id:project.id}
  const task=await api('projects','saveTask',{...key,request_id:randomUUID(),data:{title:'包内执行验证',scope:'隔离测试',acceptance:'验证包内 MCP'}})
  key.task_id=task.id
  const initialFlow=await api('flow','detail',key)
  await api('projects','transitionTask',{...key,request_id:randomUUID(),expected_revision:initialFlow.task.revision,status:'IN_PROGRESS'})
  const readOnly=await connect()
  const tools=await readOnly.listTools()
  assert.equal(tools.tools.length,8)
  assert.ok(!tools.tools.some(t=>t.name==='flow_record'))
  await assert.rejects(()=>readOnly.callTool({name:'flow_record',arguments:{}}))
  const list=content(await readOnly.callTool({name:'projects_list',arguments:{}}))
  assert.ok(list.some(p=>p.id===project.id))
  const flow=content(await readOnly.callTool({name:'flow_detail',arguments:key}))
  assert.ok(flow.task.revision>=2)
  const write=await connect(true)
  assert.ok((await write.listTools()).tools.some(t=>t.name==='flow_record'))
  await assert.rejects(()=>write.callTool({name:'data_restore',arguments:{}}))
  await assert.rejects(()=>write.callTool({name:'flow_record',arguments:{...key,acceptance:{passed:true}}}))
  const record={...key,request_id:randomUUID(),expected_revision:flow.task.revision,execution:{actor:'隔离测试',outcome:'SUCCESS',summary:'包内 MCP 已执行',state:'portable-test'},verification:{method:'TEST',scope:'包内 MCP',state:'portable-test',passed:true,covers_scope:true,notes:'官方 SDK 真实调用'}}
  const first=await write.callTool({name:'flow_record',arguments:record})
  content(first)
  assert.deepEqual(await write.callTool({name:'flow_record',arguments:record}),first)
  const conflict=await write.callTool({name:'flow_record',arguments:{...record,request_id:randomUUID()}})
  assert.equal(conflict.isError,true)
  assert.equal(JSON.parse(conflict.content[0].text).code,'CONFLICT')
  const after=await api('flow','detail',key)
  assert.equal(after.executions.length,1)
  assert.equal(after.verifications.length,1)
  assert.equal(after.acceptances.length,0)
  const reopened=await connect()
  const persisted=content(await reopened.callTool({name:'flow_detail',arguments:key}))
  assert.equal(persisted.executions.length,1)
  console.log(JSON.stringify({passed:true,zip,zipSha256:digest(await readFile(zip)),mcpSha256:digest(await readFile(mcp)),root,version:info.appVersion,schema:info.schemaVersion,checks:['package manifest','desktop live database path',...(oldExe?['1.1.0 to 1.2.0 same-schema project readback']:[]),'read-only tools','SDK read','write and replay','revision conflict','desktop and independent MCP readback']},null,2))
} finally {
  for(const client of clients) await client.close().catch(()=>{})
  if(session) await request('DELETE',`/session/${session}`).catch(()=>{})
  driver.kill()
}
