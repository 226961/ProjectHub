// 代人工验收 · 批次4：响应丢失回执恢复。真实 Tauri UI + 隔离数据目录，用页面内注入模拟传输层失败。
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,readFile,writeFile,access} from 'node:fs/promises'
import {createServer} from 'node:net'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const exe=resolve(process.env.PROJECT_HUB_TAURI_EXE??join(root,'release/tauri-v1.0.0-candidate/ProjectHubTauri.exe'))
const driverPath=join(root,'artifacts/tmp/tauri/tools/bin/tauri-driver.exe')
const edge=resolve(join(root,'artifacts/tmp/tauri/tools/edge-153.0.4234.48/msedgedriver.exe'))
for(const p of [exe,driverPath,edge])await access(p)
const parent=join(root,'artifacts/tmp/tauri/desktop')
await mkdir(parent,{recursive:true})
const dir=await mkdtemp(join(parent,'验收批次4-'))
const data=join(dir,'data')
const report={batch:4,passed:false,executable:exe,sha256:createHash('sha256').update(await readFile(exe)).digest('hex'),directory:dir,checks:[],failures:[]}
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
async function element(css){return eid(await request('POST',`/session/${session}/element`,{using:'css selector',value:css}))}
async function clickText(selector,text){const ids=await request('POST',`/session/${session}/elements`,{using:'css selector',value:selector});for(const v of ids){const id=eid(v);if((await request('GET',`/session/${session}/element/${id}/text`)).trim()===text){await request('POST',`/session/${session}/element/${id}/click`,{});return}}throw new Error('未找到控件: '+text+' (selector='+selector+')')}
async function selectValue(css,value){const ok=await execute('const s=document.querySelector(arguments[0]);if(!s)return false;s.value=arguments[1];s.dispatchEvent(new Event("change",{bubbles:true}));return s.value===arguments[1]',[css,value]);assert.ok(ok,'选择未生效: '+value)}
// 用原生 setter + input 事件写入受控输入框，避免 WebDriver 追加文本导致 React 状态不一致。
async function fillLabel(label,text){const ok=await execute('const cands=[...document.querySelectorAll("label")];let l=cands.find(x=>[...x.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()===arguments[0])||cands.find(x=>x.textContent.trim()===arguments[0])||cands.find(x=>x.textContent.includes(arguments[0]));const el=l?.querySelector("input,textarea");if(!el)return false;const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,arguments[1]);el.dispatchEvent(new Event("input",{bubbles:true}));return true',[label,text]);assert.ok(ok,'缺少字段: '+label)}
async function shot(name){const b=await request('GET',`/session/${session}/screenshot`);await writeFile(join(dir,name+'.png'),Buffer.from(b,'base64'))}
async function body(){return (await execute('return document.body.innerText')).slice(-4000)}
async function check(name,fn){try{await fn();report.checks.push(name)}catch(e){report.failures.push({name,error:e.message});try{await shot('b4-fail-'+report.failures.length)}catch{};throw e}}
async function mainNav(){await clickText('nav[aria-label="主导航"] button','项目总览');await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'))}
async function openTab(tab){await clickText('nav[aria-label="项目导航"] button',tab);await until(()=>execute('return document.querySelector("nav[aria-label=项目导航] button[aria-current=page]")?.textContent.trim()===arguments[0]',[tab]))}
async function openProject(name){
 // 编辑/详情视图会禁用主导航，先返回列表关闭编辑器
 if(await execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="返回列表")')){await clickText('button','返回列表');await until(()=>execute('return !!document.querySelector("nav[aria-label=项目导航]")||!!document.querySelector("select[aria-label=项目状态]")'))}
 await mainNav();await clickText('article[aria-label="项目：'+name+'"] button',name);await until(()=>execute('return !!document.querySelector("nav[aria-label=项目导航]")'))
}
const PROJECT_NAME='验收批次4项目'
async function openNewReq(){
 // 表单可能在任务详情等子视图中，先确保回到项目概览再进入需求池
 await openProject(PROJECT_NAME)
 await openTab('需求池');await clickText('button','新增需求')
 await until(()=>execute('return !!document.querySelector("section[aria-label=新增需求]")'))
}
async function countReq(title){return execute('return document.querySelectorAll("article[aria-label=\'需求：'+title+'\']").length')}
const call=(ns,method,input)=>unwrap(api(ns,method,input))
const save=(method,input)=>call('projects',method,{request_id:randomUUID(),...input})
let P
try{
 await until(()=>request('GET','/status',undefined,1500),15000)
 const s=await request('POST','/session',{capabilities:{alwaysMatch:{'tauri:options':{application:exe,args:[`--projecthub-root=${root}`,'--profile=test',`--test-data-dir=${data}`]}}}},90000)
 session=s.sessionId;assert.ok(session,JSON.stringify(s))
 await request('POST',`/session/${session}/timeouts`,{script:60000,implicit:0,pageLoad:30000})
 await until(()=>execute('return !!window.projectHub&&!!document.querySelector("nav[aria-label=主导航]")'))
 const st=unwrap(await api('system','getStatus'));assert.equal(st.runtime,'tauri')

 P=unwrap(await api('projects','saveProject',{request_id:randomUUID(),data:{name:'验收批次4项目',goal:'回执恢复验收',tech_stack:''}})).id
 const t=unwrap(await api('projects','saveTask',{request_id:randomUUID(),project_id:P,data:{title:'回执结果任务',scope:'范围',acceptance:'核对'}})).id
 unwrap(await api('projects','transitionTask',{request_id:randomUUID(),project_id:P,task_id:t,expected_revision:1,status:'IN_PROGRESS',reason:''}))
 // 捕获原始桥接函数，供每步注入前重置
 await execute('window.__orig={reqSave:window.projectHub.requirements.save,receiptsRead:window.projectHub.receipts.read,flowDetail:window.projectHub.flow.detail,flowRecord:window.projectHub.flow.record};window.__c={save:0,read:0};window.__reset=()=>{const o=window.__orig;window.projectHub.requirements.save=o.reqSave;window.projectHub.receipts.read=o.receiptsRead;window.projectHub.flow.detail=o.flowDetail;window.projectHub.flow.record=o.flowRecord;window.__c={save:0,read:0}}')
 const counts=()=>execute('return window.__c')
 await openProject('验收批次4项目')

 // 4.1 正常保存不查询回执
 await check('4.1 正常保存成功且不查询回执',async()=>{
  await execute('window.__reset();const s=window.__orig.reqSave,r=window.__orig.receiptsRead;window.projectHub.requirements.save=async i=>{window.__c.save++;return s(i)};window.projectHub.receipts.read=async i=>{window.__c.read++;return r(i)}')
  await openNewReq()
  await fillLabel('需求标题（必填）','正常保存需求')
  await clickText('button','保存需求')
  await until(()=>execute('return [...document.querySelectorAll("[role=status]")].some(n=>n.textContent.trim()==="已保存")'))
  await until(async()=>await countReq('正常保存需求')===1)
  const c=await counts();assert.equal(c.save,1,'保存次数 '+c.save);assert.equal(c.read,0,'不应查询回执，实际 '+c.read)
  await shot('b4-1-normal')
 })

 // 4.2 保存成功但回读失败：只重读，不重复写（结果登记表单 onSaved 会抛刷新错误）
 await check('4.2 保存成功回读失败只允许重读且不重复写',async()=>{
  await execute('window.__reset();const rec=window.__orig.flowRecord;window.projectHub.flow.record=async i=>{window.__c.save++;return rec(i)}')
  await openTab('阶段与任务')
  await until(()=>execute('return !!document.querySelector("details[data-phase-id=\'NONE\']")'))
  if(!(await execute('return document.querySelector("details[data-phase-id=\'NONE\']").open'))){const sid=await element('details[data-phase-id="NONE"] summary');await request('POST',`/session/${session}/element/${sid}/click`,{})}
  await clickText('#task-'+t+' button','登记执行')
  await until(()=>execute('return !!document.querySelector("select[aria-label=执行结果（必选）]")'))
  await fillLabel('执行者或工具（必填）','注入执行者')
  await selectValue('select[aria-label="执行结果（必选）"]','SUCCESS')
  await fillLabel('结果摘要（必填）','注入摘要')
  await fillLabel('代码或文档状态（必填）','b4')
  // 保存后的刷新首次失败
  await execute('const real=window.__orig.flowDetail;let failed=false;window.projectHub.flow.detail=async i=>{if(!failed){failed=true;throw new Error("refresh failed (injected)")}return real(i)}')
  await clickText('button','保存结果记录')
  await until(()=>execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="只重读已保存结果")'))
  assert.equal(await execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="查询或安全重试原请求")'),false)
  assert.ok((await execute('return document.body.innerText')).includes('已保存'),'缺少已保存提示')
  assert.equal(await execute('return document.body.innerText.includes("刷新确认失败")'),true)
  await shot('b4-2-saved-pending')
  await clickText('button','只重读已保存结果')
  await until(()=>execute('return document.body.innerText.includes("结果与状态已保存")'))
  const c=await counts();assert.equal(c.save,1,'重读不应再次写入，保存次数 '+c.save)
  await shot('b4-2-reread')
 })

 // 4.3 保存响应丢失：真实写入后抛错，回执查询确认真实已保存，不新增第二条
 await check('4.3 保存响应丢失经回执确认已保存且不重复写入',async()=>{
  await execute('window.__reset();const s=window.__orig.reqSave,r=window.__orig.receiptsRead;window.projectHub.requirements.save=async i=>{window.__c.save++;const res=await s(i);if(res.ok)throw new Error("transport disconnected (injected)");return res};window.projectHub.receipts.read=async i=>{window.__c.read++;return r(i)}')
  await openNewReq()
  await fillLabel('需求标题（必填）','响应丢失需求')
  await clickText('button','保存需求')
  await until(()=>execute('return [...document.querySelectorAll("[role=status]")].some(n=>n.textContent.trim()==="已保存")'))
  await until(async()=>await countReq('响应丢失需求')===1)
  const c=await counts();assert.equal(c.save,1,'不应重复写入，实际保存次数 '+c.save);assert.ok(c.read>=1,'应查询回执')
  assert.equal(await countReq('响应丢失需求'),1,'不应出现第二条')
  await shot('b4-3-lost-response')
 })

 // 4.4 明确业务拒绝：显示错误、可编辑、不进入查询重试
 await check('4.4 明确业务拒绝不查询回执且保持可编辑',async()=>{
  await execute('window.__reset();window.projectHub.requirements.save=async()=>{window.__c.save++;return {ok:false,error:{code:"BUSINESS_RULE",message:"业务规则拒绝（注入）"}}};window.projectHub.receipts.read=async()=>{window.__c.read++;return {ok:true,value:{id:"x"}}}')
  await openNewReq()
  await fillLabel('需求标题（必填）','业务拒绝需求')
  await clickText('button','保存需求')
  await until(()=>execute('return !!document.querySelector("[role=alert]")&&document.body.innerText.includes("业务规则拒绝（注入）")'))
  assert.equal(await execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="查询或安全重试原请求")'),false)
  assert.equal(await execute('return document.querySelector("section[aria-label=新增需求] input")?.disabled'),false)
  const c=await counts();assert.equal(c.save,1);assert.equal(c.read,0,'业务拒绝不应查询回执')
  await shot('b4-4-business-reject')
  await clickText('button','取消编辑（不保存）')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','放弃未保存内容')
 })

 // 4.5 结果未知时离开：提示未保存，不承诺撤销写入
 await check('4.5 结果未知时离开提示输入保留且不承诺撤销写入',async()=>{
  await execute('window.__reset();window.projectHub.requirements.save=async()=>{window.__c.save++;throw new Error("transport disconnected (injected)")};window.projectHub.receipts.read=async i=>{window.__c.read++;return {ok:false,error:{code:"NOT_FOUND",message:"未找到回执"}}}')
  await openNewReq()
  await fillLabel('需求标题（必填）','未确认需求')
  await clickText('button','保存需求')
  await until(()=>execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="查询或安全重试原请求")'))
  const err=await execute('return document.querySelector("[role=alert]")?.innerText??""')
  assert.ok(err.includes('未确认'),'未知态应说明未确认: '+err)
  await shot('b4-5-unknown')
  await clickText('button','取消编辑（不保存）')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  const txt=await body()
  assert.equal(/撤销写入|取消写入|已撤销/.test(txt),false,'不应承诺撤销已发生的写入')
  await shot('b4-5-leave-prompt')
  await clickText('button','放弃未保存内容')
 })

 report.passed=report.failures.length===0
}catch(e){report.failures.push({name:'执行异常',error:e.stack??String(e)});try{await shot('b4-failure')}catch{};try{report.pageText=await body()}catch{}}
finally{
 try{if(session)await request('DELETE',`/session/${session}`,undefined,15000)}catch(e){report.cleanupError=String(e)}
 if(driver.exitCode===null)driver.kill()
 await writeFile(join(dir,'driver.log'),log.join(''))
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report,null,2))
 if(!report.passed)process.exitCode=1
}
