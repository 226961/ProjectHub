// 代人工验收 · 批次1：草稿与已保存保护。真实 Tauri UI + 隔离数据目录，失败即截图并报页面文本。
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,readFile,writeFile,access} from 'node:fs/promises'
import {createServer} from 'node:net'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fillLabelInPage} from './lib/tauri-acceptance.mjs'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const exe=resolve(process.env.PROJECT_HUB_TAURI_EXE??join(root,'release/tauri-v1.0.0-candidate/ProjectHubTauri.exe'))
const driverPath=join(root,'artifacts/tmp/tauri/tools/bin/tauri-driver.exe')
const edge=resolve(join(root,'artifacts/tmp/tauri/tools/edge-153.0.4234.48/msedgedriver.exe'))
for(const p of [exe,driverPath,edge])await access(p)
const parent=join(root,'artifacts/tmp/tauri/desktop')
await mkdir(parent,{recursive:true})
const dir=await mkdtemp(join(parent,'验收批次1-'))
const data=join(dir,'data')
const report={batch:1,passed:false,executable:exe,sha256:createHash('sha256').update(await readFile(exe)).digest('hex'),directory:dir,checks:[],failures:[]}
const log=[]
const delay=ms=>new Promise(r=>setTimeout(r,ms))
async function unusedPort(){const s=createServer();await new Promise((a,b)=>{s.once('error',b);s.listen(0,'127.0.0.1',a)});const p=s.address().port;await new Promise(a=>s.close(a));return p}
const port=await unusedPort(),nativePort=await unusedPort(),base=`http://127.0.0.1:${port}`
const driver=spawn(driverPath,['--port',String(port),'--native-port',String(nativePort),'--native-driver',edge],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']})
driver.stdout.on('data',b=>log.push(b.toString()));driver.stderr.on('data',b=>log.push(b.toString()))
let session,spawnError
driver.once('error',e=>{spawnError=e})
async function request(method,path,body,timeout=15000){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});const v=await r.json();if(!r.ok||typeof v.value?.error==='string')throw new Error(`${method} ${path}: ${JSON.stringify(v)}`);return v.value}
async function until(action,timeout=12000){const deadline=Date.now()+timeout;let last;while(Date.now()<deadline){try{const r=await action();if(r)return r}catch(e){last=e}if(spawnError)throw spawnError;if(driver.exitCode!==null)throw new Error('driver exited '+driver.exitCode+': '+log.join(''));await delay(150)}throw last??new Error('timeout')}
async function execute(script,args=[]){return request('POST',`/session/${session}/execute/sync`,{script,args})}
async function api(ns,method,input){return request('POST',`/session/${session}/execute/async`,{script:`const done=arguments[arguments.length-1];const [n,m,i]=arguments;window.projectHub[n][m](i).then(done,e=>done({transportError:String(e)}))`,args:[ns,method,input??null]},65000)}
function unwrap(r){assert.equal(r?.ok,true,JSON.stringify(r));return r.value}
const eid=r=>r['element-6066-11e4-a52e-4f735466cecf']
async function clickText(selector,text){const ids=await request('POST',`/session/${session}/elements`,{using:'css selector',value:selector});for(const v of ids){const id=eid(v);if((await request('GET',`/session/${session}/element/${id}/text`)).trim()===text){await request('POST',`/session/${session}/element/${id}/click`,{});return}}throw new Error('未找到控件: '+text)}
// 填表统一走原生 setter（见 scripts/lib/tauri-acceptance.mjs），避免旧写法往值里塞前缀。
async function fillLabel(label,text){await fillLabelInPage(execute,label,text)}
async function shot(name){const b=await request('GET',`/session/${session}/screenshot`);await writeFile(join(dir,name+'.png'),Buffer.from(b,'base64'))}
async function body(){return (await execute('return document.body.innerText')).slice(-3000)}
async function check(name,fn){try{await fn();report.checks.push(name)}catch(e){report.failures.push({name,error:e.message});throw e}}
async function openProject(name){await clickText('nav[aria-label="主导航"] button','项目总览');await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'));await clickText('aside button',name);await until(()=>execute('return !!document.querySelector("[aria-label=项目导航]")'))}
let projectName
try{
 await until(()=>request('GET','/status',undefined,1500),15000)
 const s=await request('POST','/session',{capabilities:{alwaysMatch:{'tauri:options':{application:exe,args:[`--projecthub-root=${root}`,'--profile=test',`--test-data-dir=${data}`]}}}},90000)
 session=s.sessionId;assert.ok(session,JSON.stringify(s))
 await request('POST',`/session/${session}/timeouts`,{script:60000,implicit:0,pageLoad:30000})
 await until(()=>execute('return !!window.projectHub&&!!document.querySelector("nav[aria-label=主导航]")'))
 const st=unwrap(await api('system','getStatus'));assert.equal(st.runtime,'tauri');assert.equal(resolve(st.databasePath),join(data,'project-hub.sqlite'))
 projectName='验收批次1项目';unwrap(await api('projects','saveProject',{request_id:randomUUID(),data:{name:projectName,goal:'验收用',tech_stack:''}}))
 await openProject(projectName)

 await check('1.1 关键入口未保存切页签有确认，继续编辑保留，放弃才离开',async()=>{
  await clickText('nav[aria-label="项目导航"] button','概览')
  await clickText('summary','关键入口 · 0')
  await clickText('button','登记关键入口')
  await fillLabel('入口名称','待验收入口')
  await clickText('nav[aria-label="项目导航"] button','阶段与任务')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await shot('b1-dirty-prompt')
  await clickText('button','继续编辑')
  await until(()=>execute('return [...document.querySelectorAll("input")].some(i=>i.value==="待验收入口")'))
  await clickText('nav[aria-label="项目导航"] button','阶段与任务')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','放弃未保存内容')
  await until(()=>execute('return !!document.querySelector("[aria-label=项目任务]")'))
  assert.equal(await execute('return document.body.innerText.includes("待验收入口")'),false)
 })

 await check('1.2 结项草稿未保存切页签有确认，继续编辑保留，放弃',async()=>{
  await clickText('nav[aria-label="项目导航"] button','资料与 Git')
  await clickText('button','生成收尾草稿')
  await until(()=>execute('return [...document.querySelectorAll("label")].some(x=>x.textContent.includes("实际版本"))'))
  await fillLabel('实际版本','未保存版本v')
  await clickText('nav[aria-label="项目导航"] button','概览')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await shot('b1-closeout-prompt')
  await clickText('button','继续编辑')
  await until(()=>execute('return [...document.querySelectorAll("textarea,input")].some(e=>e.value==="未保存版本v")'))
  await clickText('nav[aria-label="项目导航"] button','概览')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','放弃未保存内容')
  await until(()=>execute('return document.querySelector("nav[aria-label=项目导航] button[aria-current=page]")?.textContent.trim()==="概览"'))
 })

 await check('1.3 关键入口保存成功后切页签无未保存提示',async()=>{
  await clickText('nav[aria-label="项目导航"] button','概览')
  const summary=await request('POST',`/session/${session}/elements`,{using:'css selector',value:'summary'})
  for(const v of summary){const id=eid(v);const t=(await request('GET',`/session/${session}/element/${id}/text`)).trim();if(t.startsWith('关键入口')){await request('POST',`/session/${session}/element/${id}/click`,{});break}}
  await clickText('button','登记关键入口')
  await fillLabel('入口名称','验收保存入口')
  await fillLabel('本地相对或绝对路径','src')
  await clickText('button','保存入口')
  await until(()=>execute('return document.body.innerText.includes("规则监督")'))
  await delay(300)
  await clickText('nav[aria-label="项目导航"] button','阶段与任务')
  await delay(300)
  assert.equal(await execute('return document.body.innerText.includes("有未保存的输入")'),false)
  await shot('b1-saved-release')
 })

 report.passed=report.failures.length===0
}catch(e){report.failures.push({name:'执行异常',error:e.stack??String(e)});try{await shot('b1-failure')}catch{};try{report.pageText=await body()}catch{}}
finally{
 try{if(session)await request('DELETE',`/session/${session}`,undefined,15000)}catch(e){report.cleanupError=String(e)}
 if(driver.exitCode===null)driver.kill()
 await writeFile(join(dir,'driver.log'),log.join(''))
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report,null,2))
 if(!report.passed)process.exitCode=1
}
