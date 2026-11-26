// 代人工验收 · 批次2：需求入口与一次性定位。真实 Tauri UI + 隔离数据目录，失败即截图并报页面文本。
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
const dir=await mkdtemp(join(parent,'验收批次2-'))
const data=join(dir,'data')
const report={batch:2,passed:false,executable:exe,sha256:createHash('sha256').update(await readFile(exe)).digest('hex'),directory:dir,checks:[],failures:[]}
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
async function selectValue(css,value){const ok=await execute('const s=document.querySelector(arguments[0]);if(!s)return false;s.value=arguments[1];s.dispatchEvent(new Event("change",{bubbles:true}));return s.value===arguments[1]',[css,value]);assert.ok(ok,'筛选未生效: '+value)}
async function shot(name){const b=await request('GET',`/session/${session}/screenshot`);await writeFile(join(dir,name+'.png'),Buffer.from(b,'base64'))}
async function body(){return (await execute('return document.body.innerText')).slice(-3500)}
async function check(name,fn){try{await fn();report.checks.push(name)}catch(e){report.failures.push({name,error:e.message});try{await shot('b2-fail-'+report.failures.length)}catch{};throw e}}
async function mainNav(){await clickText('nav[aria-label="主导航"] button','项目总览');await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'))}
async function openTab(tab){await clickText('nav[aria-label="项目导航"] button',tab);await until(()=>execute('return document.querySelector("nav[aria-label=项目导航] button[aria-current=page]")?.textContent.trim()===arguments[0]',[tab]))}
let P,empty,Q
try{
 await until(()=>request('GET','/status',undefined,1500),15000)
 const s=await request('POST','/session',{capabilities:{alwaysMatch:{'tauri:options':{application:exe,args:[`--projecthub-root=${root}`,'--profile=test',`--test-data-dir=${data}`]}}}},90000)
 session=s.sessionId;assert.ok(session,JSON.stringify(s))
 await request('POST',`/session/${session}/timeouts`,{script:60000,implicit:0,pageLoad:30000})
 await until(()=>execute('return !!window.projectHub&&!!document.querySelector("nav[aria-label=主导航]")'))
 const st=unwrap(await api('system','getStatus'));assert.equal(st.runtime,'tauri')

 // 造数据：项目 P（1 条 NEW 需求 + 1 条已转任务需求）、空项目 Q
 P=unwrap(await api('projects','saveProject',{request_id:randomUUID(),data:{name:'验收批次2项目',goal:'需求入口验收',tech_stack:''}}))
 Q=unwrap(await api('projects','saveProject',{request_id:randomUUID(),data:{name:'验收批次2空项目',goal:'',tech_stack:''}}))
 unwrap(await api('requirements','save',{request_id:randomUUID(),project_id:P.id,id:null,expected_revision:null,data:{title:'待处理需求R',description:'',category:'',priority:1}}))
 const r2=unwrap(await api('requirements','save',{request_id:randomUUID(),project_id:P.id,id:null,expected_revision:null,data:{title:'来源需求R2',description:'',category:'',priority:1}}))
 const rev2=unwrap(await api('projects','detail',{project_id:P.id})).requirements.find(x=>x.id===r2.id).revision
 unwrap(await api('requirements','convert',{request_id:randomUUID(),project_id:P.id,requirement_id:r2.id,expected_revision:rev2,data:{title:'来源转换任务',description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1}}))
 await mainNav()

 // 2.1 首页关注区“新想法待处理”点项目名 → 需求池 NEW
 await check('2.1 首页新想法待处理入口进入需求池并筛选 NEW',async()=>{
  await until(()=>execute('return document.body.innerText.includes("新想法待处理")'))
  const ids=await request('POST',`/session/${session}/elements`,{using:'css selector',value:'section[aria-label="需要你关注"] button'})
  let clicked=false
  for(const v of ids){const id=eid(v);const t=(await request('GET',`/session/${session}/element/${id}/text`)).trim();if(t==='验收批次2项目'){await request('POST',`/session/${session}/element/${id}/click`,{});clicked=true;break}}
  assert.ok(clicked,'未找到关注区项目按钮')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选需求状态]")'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'NEW')
  assert.equal(await execute('return !!document.querySelector("article[aria-label=\'需求：待处理需求R\']")'),true)
  assert.equal(await execute('return !!document.querySelector("article[aria-label=\'需求：来源需求R2\']")'),false)
  await shot('b2-1-attention-new')
 })

 // 2.2 项目总览卡片“N 项待处理需求” → 需求池 NEW
 await check('2.2 项目卡片待处理需求入口进入需求池并筛选 NEW',async()=>{
  await mainNav()
  await until(()=>execute('return !!document.querySelector("article[aria-label=\'项目：验收批次2项目\']")'))
  const ids=await request('POST',`/session/${session}/elements`,{using:'css selector',value:'article[aria-label="项目：验收批次2项目"] button'})
  let clicked=false
  for(const v of ids){const id=eid(v);const t=(await request('GET',`/session/${session}/element/${id}/text`)).trim();if(t.includes('待处理需求')){await request('POST',`/session/${session}/element/${id}/click`,{});clicked=true;break}}
  assert.ok(clicked,'未找到项目卡片待处理需求按钮')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选需求状态]")'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'NEW')
  await shot('b2-2-card-new')
 })

 // 2.3 任务行来源需求链接 → 切需求池、放开筛选、聚焦
 await check('2.3 来源需求定位切需求池并聚焦（筛选挡住时放开）',async()=>{
  await selectValue('select[aria-label="筛选需求状态"]','NEW')
  await openTab('阶段与任务')
  await until(()=>execute('return !!document.querySelector("details[data-phase-id=\'NONE\']")'))
  const open=await execute('return document.querySelector("details[data-phase-id=\'NONE\']").open')
  if(!open){const sid=await element('details[data-phase-id="NONE"] summary');await request('POST',`/session/${session}/element/${sid}/click`,{})}
  await until(()=>execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="来源需求R2")'))
  await clickText('button','来源需求R2')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选需求状态]")'))
  await until(()=>execute('return document.activeElement?.id==="requirement-'+r2.id+'"'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'ALL')
  await shot('b2-3-source-reveal')
 })

 // 2.4 定位后改 HANDLED，切页签再回来仍 HANDLED
 await check('2.4 定位后改 HANDLED，离开再返回保留筛选',async()=>{
  await selectValue('select[aria-label="筛选需求状态"]','HANDLED')
  await openTab('概览')
  await openTab('需求池')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选需求状态]")'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'HANDLED')
  await shot('b2-4-filter-kept')
 })

 // 2.5 再次点同一来源需求 → 仍能重新定位
 await check('2.5 再次点击同一来源需求可重新定位',async()=>{
  await openTab('阶段与任务')
  await until(()=>execute('return [...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="来源需求R2")'))
  await clickText('button','来源需求R2')
  await until(()=>execute('return document.activeElement?.id==="requirement-'+r2.id+'"'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选需求状态]").value'),'ALL')
  await shot('b2-5-reveal-again')
 })

 // 2.6 空项目入口 → 空状态、无报错
 await check('2.6 空项目需求入口无报错且显示空状态',async()=>{
  await mainNav()
  await until(()=>execute('return !!document.querySelector("article[aria-label=\'项目：验收批次2空项目\']")'))
  // 零需求项目不显示无效的“待处理需求”入口；进入其需求池应显示空状态、无报错
  const cardBtns=await request('POST',`/session/${session}/elements`,{using:'css selector',value:'article[aria-label="项目：验收批次2空项目"] button'})
  let hasReqEntry=false
  for(const v of cardBtns){const t=(await request('GET',`/session/${session}/element/${eid(v)}/text`)).trim();if(t.includes('待处理需求'))hasReqEntry=true}
  assert.equal(hasReqEntry,false,'零需求项目不应显示待处理需求入口')
  await clickText('article[aria-label="项目：验收批次2空项目"] button','验收批次2空项目')
  await until(()=>execute('return !!document.querySelector("nav[aria-label=项目导航]")'))
  await openTab('需求池')
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选需求状态]")'))
  assert.equal(await execute('return document.body.innerText.includes("当前项目中未找到这条需求")'),false)
  assert.equal(await execute('return document.querySelectorAll("article[aria-label^=\'需求：\']").length'),0)
  assert.equal(await execute('return document.body.innerText.includes("暂时没有需求")'),true)
  await shot('b2-6-empty')
 })

 report.passed=report.failures.length===0
}catch(e){report.failures.push({name:'执行异常',error:e.stack??String(e)});try{await shot('b2-failure')}catch{};try{report.pageText=await body()}catch{}}
finally{
 try{if(session)await request('DELETE',`/session/${session}`,undefined,15000)}catch(e){report.cleanupError=String(e)}
 if(driver.exitCode===null)driver.kill()
 await writeFile(join(dir,'driver.log'),log.join(''))
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report,null,2))
 if(!report.passed)process.exitCode=1
}
