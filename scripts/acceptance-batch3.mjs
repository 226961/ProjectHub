// 代人工验收 · 批次3：状态提示与摘要收口。真实 Tauri UI + 隔离数据目录。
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
const dir=await mkdtemp(join(parent,'验收批次3-'))
const data=join(dir,'data')
const report={batch:3,passed:false,executable:exe,sha256:createHash('sha256').update(await readFile(exe)).digest('hex'),directory:dir,checks:[],failures:[]}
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
async function clickText(selector,text){const ids=await request('POST',`/session/${session}/elements`,{using:'css selector',value:selector});for(const v of ids){const id=eid(v);if((await request('GET',`/session/${session}/element/${id}/text`)).trim()===text){await request('POST',`/session/${session}/element/${id}/click`,{});return}}throw new Error('未找到控件: '+text+' (selector='+selector+')')}
async function selectValue(css,value){const ok=await execute('const s=document.querySelector(arguments[0]);if(!s)return false;s.value=arguments[1];s.dispatchEvent(new Event("change",{bubbles:true}));return s.value===arguments[1]',[css,value]);assert.ok(ok,'筛选未生效: '+value)}
async function checkLabel(label){const r=await execute('const l=[...document.querySelectorAll("label")].find(x=>x.textContent.includes(arguments[0]));return l?.querySelector("input[type=checkbox]")??null',[label]);assert.ok(r,'缺少复选框: '+label);const id=eid(r);if(!(await request('GET',`/session/${session}/element/${id}/selected`)).selected)await request('POST',`/session/${session}/element/${id}/click`,{})}
async function shot(name){const b=await request('GET',`/session/${session}/screenshot`);await writeFile(join(dir,name+'.png'),Buffer.from(b,'base64'))}
async function body(){return (await execute('return document.body.innerText')).slice(-4000)}
async function check(name,fn){try{await fn();report.checks.push(name)}catch(e){report.failures.push({name,error:e.message});try{await shot('b3-fail-'+report.failures.length)}catch{};throw e}}
async function mainNav(){await clickText('nav[aria-label="主导航"] button','项目总览');await until(()=>execute('return !!document.querySelector("select[aria-label=项目状态]")'))}
async function openTab(tab){await clickText('nav[aria-label="项目导航"] button',tab);await until(()=>execute('return document.querySelector("nav[aria-label=项目导航] button[aria-current=page]")?.textContent.trim()===arguments[0]',[tab]))}
async function openProject(name){await mainNav();await clickText('article[aria-label="项目：'+name+'"] button',name);await until(()=>execute('return !!document.querySelector("nav[aria-label=项目导航]")'))}
async function call(ns,method,input){return unwrap(await api(ns,method,input))}
async function save(method,input){return call('projects',method,{request_id:randomUUID(),...input})}
let P
try{
 await until(()=>request('GET','/status',undefined,1500),15000)
 const s=await request('POST','/session',{capabilities:{alwaysMatch:{'tauri:options':{application:exe,args:[`--projecthub-root=${root}`,'--profile=test',`--test-data-dir=${data}`]}}}},90000)
 session=s.sessionId;assert.ok(session,JSON.stringify(s))
 await request('POST',`/session/${session}/timeouts`,{script:60000,implicit:0,pageLoad:30000})
 await until(()=>execute('return !!window.projectHub&&!!document.querySelector("nav[aria-label=主导航]")'))
 const st=await call('system','getStatus');assert.equal(st.runtime,'tauri')

 // 造数据
 P=(await save('saveProject',{data:{name:'验收批次3项目',goal:'状态提示验收',tech_stack:''}})).id
 const t1=(await save('saveTask',{project_id:P,data:{title:'计划任务A',scope:'范围',acceptance:'核对'}})).id
 const t2=(await save('saveTask',{project_id:P,data:{title:'重开任务B',scope:'范围',acceptance:'核对'}})).id
 const t3=(await save('saveTask',{project_id:P,data:{title:'需补验证任务C',scope:'范围',acceptance:'核对'}})).id
 // t2 → ACCEPTED：先 execution+verification，再 acceptance
 await save('transitionTask',{project_id:P,task_id:t2,expected_revision:1,status:'IN_PROGRESS',reason:''})
 await call('flow','record',{project_id:P,task_id:t2,request_id:randomUUID(),expected_revision:2,execution:{actor:'隔离执行',outcome:'SUCCESS',summary:'已实现',state:'batch3'},verification:{method:'TEST',scope:'完整范围',state:'batch3',passed:true,covers_scope:true,notes:'隔离验证'}})
 const t2Detail=await call('flow','detail',{project_id:P,task_id:t2})
 const vid=t2Detail.verifications[0].id
 await call('flow','record',{project_id:P,task_id:t2,request_id:randomUUID(),expected_revision:t2Detail.task.revision,execution_id:t2Detail.executions[0].id,acceptance:{passed:true,notes:'隔离验收',verification_ids:[vid]}})
 assert.equal((await call('flow','detail',{project_id:P,task_id:t2})).task.status,'ACCEPTED')
 // t3 → VERIFIED 但不可验收（局部覆盖）→ 需补验证
 await save('transitionTask',{project_id:P,task_id:t3,expected_revision:1,status:'IN_PROGRESS',reason:''})
 await call('flow','record',{project_id:P,task_id:t3,request_id:randomUUID(),expected_revision:2,execution:{actor:'隔离执行',outcome:'SUCCESS',summary:'部分实现',state:'batch3'},verification:{method:'TEST',scope:'局部范围',state:'batch3',passed:true,covers_scope:false,notes:'仅局部'}})
 await openProject('验收批次3项目')
 await openTab('阶段与任务')

 // 3.1 PLANNED → IN_PROGRESS 出现新轮次提示
 await check('3.1 PLANNED 切进行中出现新工作轮次提示',async()=>{
  await clickText('#task-'+t1+' button','调整任务状态')
  await until(()=>execute('return !!document.querySelector("[aria-label=新任务状态]")'))
  await selectValue('select[aria-label="新任务状态"]','IN_PROGRESS')
  await until(()=>execute('return !!document.querySelector("section[aria-label=新工作轮次影响]")'))
  const txt=await execute('return document.querySelector("section[aria-label=新工作轮次影响]").innerText')
  assert.ok(txt.includes('本次操作将开启新工作轮次'),txt)
  assert.ok(txt.includes('工作轮次 1 → 2'),txt)
  assert.ok(txt.includes('未关联'),txt)
  assert.ok(txt.includes('原执行、验证及验收记录保留'),txt)
  await shot('b3-1-new-round')
  assert.equal(await execute('return !!document.querySelector("section[aria-label=已验收任务重开影响]")'),false)
 })

 // 3.2 同状态 PLANNED 不出现新轮次提示
 await check('3.2 同状态提交不出现新轮次提示',async()=>{
  await selectValue('select[aria-label="新任务状态"]','PLANNED')
  await delay(200)
  assert.equal(await execute('return !!document.querySelector("section[aria-label=新工作轮次影响]")'),false)
  await clickText('button','取消编辑（不保存）')
  await until(()=>execute('return !!document.querySelector("[aria-label=项目任务]")'))
 })

 // 3.3 已验收任务重开提示与重开确认分开
 await check('3.3 已验收任务重开显示独立确认且不伪装新轮次',async()=>{
  await clickText('#task-'+t2+' button','调整任务状态')
  await until(()=>execute('return !!document.querySelector("[aria-label=新任务状态]")'))
  await selectValue('select[aria-label="新任务状态"]','IN_PROGRESS')
  await until(()=>execute('return !!document.querySelector("section[aria-label=已验收任务重开影响]")'))
  const txt=await execute('return document.querySelector("section[aria-label=已验收任务重开影响]").innerText')
  assert.ok(txt.includes('重开将结束当前验收状态'),txt)
  assert.ok(await execute('return [...document.querySelectorAll("label")].some(l=>l.textContent.includes("已验收任务重开原因（必填）"))'))
  assert.ok(await execute('return [...document.querySelectorAll("label")].some(l=>l.textContent.includes("我明确确认重开此已验收任务"))'))
  assert.equal(await execute('return !!document.querySelector("section[aria-label=新工作轮次影响]")'),false)
  await shot('b3-3-reopen')
  await clickText('button','取消编辑（不保存）')
  await until(()=>execute('return document.body.innerText.includes("有未保存的输入")'))
  await clickText('button','放弃未保存内容')
  await until(()=>execute('return !!document.querySelector("[aria-label=项目任务]")'))
 })

 // 3.4 过期文案消除
 await check('3.4 页脚与系统/编辑页无过期文案',async()=>{
  const foot=await execute('return document.body.innerText')
  assert.ok(foot.includes('Windows 桌面版 · 本地运行'),'页脚缺正确文案')
  assert.ok(foot.includes('本地优先'),'页脚缺本地优先')
  assert.equal(foot.includes('V0.4 候选'),false)
  await clickText('nav[aria-label="主导航"] button','系统信息')
  await until(()=>execute('return document.body.innerText.includes("系统信息")'))
  const sys=await body()
  assert.equal(sys.includes('A1 基础检查'),false)
  await openProject('验收批次3项目')
  await openTab('概览')
  await clickText('button','编辑目标')
  await until(()=>execute('return document.body.innerText.includes("保存项目")'))
  const edit=await body()
  assert.equal(edit.includes('A5 重定位'),false)
  assert.equal(edit.includes('重定位在 A5'),false)
  await clickText('button','取消编辑（不保存）')
 })

 // 3.5 首页需补验证数与项目内筛选数一致
 await check('3.5 首页需补验证数与项目内需补验证任务数一致',async()=>{
  await mainNav()
  const card=await execute('const a=document.querySelector("article[aria-label=\'项目：验收批次3项目\']");return a?a.innerText:""')
  const m=card.match(/(\d+)\s*项需补验证/)
  assert.ok(m,'项目卡片无需补验证计数: '+card)
  const homeCount=Number(m[1])
  await clickText('article[aria-label="项目：验收批次3项目"] button',(homeCount+' 项需补验证'))
  await until(()=>execute('return !!document.querySelector("select[aria-label=筛选任务状态]")'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选任务状态]").value'),'NEEDS_VERIFICATION')
  const rows=await execute('return document.querySelectorAll("[id^=task-]").length')
  assert.equal(rows,homeCount,'首页计数与项目内任务数不一致: '+homeCount+' vs '+rows)
  await shot('b3-5-needs-verification')
 })

 // 3.6 四项目关注区展开收起
 await check('3.6 四项目关注区每类显示项目数并可展开收起',async()=>{
  await call('requirements','save',{request_id:randomUUID(),project_id:P,id:null,expected_revision:null,data:{title:'新想法主项目',description:'',category:'',priority:1}})
  for(const name of ['验收批次3甲','验收批次3乙','验收批次3丙']){
   const p=(await save('saveProject',{data:{name,goal:'',tech_stack:''}})).id
   await call('requirements','save',{request_id:randomUUID(),project_id:p,id:null,expected_revision:null,data:{title:'新想法'+name,description:'',category:'',priority:1}})
  }
  await mainNav()
  const att='section[aria-label="需要你关注"]'
  const grp='a=>{const s=document.querySelector(a);return [...s.querySelectorAll("div")].find(d=>[...d.children].some(c=>c.tagName==="STRONG"&&c.textContent.includes("新想法待处理")))}'
  const count=()=>execute('const g=('+grp+')(arguments[0]);return g?[...g.querySelectorAll("button")].filter(b=>b.textContent.trim().startsWith("验收批次3")).length:-1',[att])
  await until(async()=>{const t=await execute('const g=('+grp+')(arguments[0]);return g?g.innerText:""',[att]);return t.includes('4 个项目')})
  const newGroup=await execute('const g=('+grp+')(arguments[0]);return g?g.innerText:""',[att])
  assert.ok(/\d\s*个项目/.test(newGroup),'新想法待处理未显示项目数: '+newGroup)
  // 首页关注区已改为默认收起：涉及 3 个及以上项目时不直接铺开项目名。
  const before=await count();assert.equal(before,0,'展开前默认收起，实际显示 '+before)
  const expand=await execute('const g=('+grp+')(arguments[0]);const b=g?[...g.querySelectorAll("button")].find(x=>x.textContent.startsWith("展开全部")):null;return b?b.textContent.trim():null',[att])
  assert.ok(expand,'未找到展开全部按钮: '+newGroup)
  assert.ok(expand.includes('4'),'展开按钮应显示 4 个项目: '+expand)
  await clickText(att+' button',expand)
  await until(async()=>await count()===4)
  const collapse=await execute('const g=('+grp+')(arguments[0]);return g?[...g.querySelectorAll("button")].some(b=>b.textContent.trim()==="收起项目"):false',[att])
  assert.ok(collapse,'未找到收起项目按钮')
  await clickText(att+' button','收起项目')
  await until(async()=>await count()===0)
  await shot('b3-6-attention-projects')
 })

 report.passed=report.failures.length===0
}catch(e){report.failures.push({name:'执行异常',error:e.stack??String(e)});try{await shot('b3-failure')}catch{};try{report.pageText=await body()}catch{}}
finally{
 try{if(session)await request('DELETE',`/session/${session}`,undefined,15000)}catch(e){report.cleanupError=String(e)}
 if(driver.exitCode===null)driver.kill()
 await writeFile(join(dir,'driver.log'),log.join(''))
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report,null,2))
 if(!report.passed)process.exitCode=1
}
