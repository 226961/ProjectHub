// 复用已有 playwright-core；不新增依赖，不启动 Tauri 或业务数据库。
// PROJECTHUB_PLAYWRIGHT_MODULE 指向 playwright-core/index.mjs，可选 PROJECTHUB_BROWSER_EXECUTABLE。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React,{useState} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {FormPanel} from '/projects/FormPanel.tsx'
import {ResultForm} from '/lifecycle/ResultForm.tsx'
const root=createRoot(document.getElementById('root'))
const ok=()=>({ok:true,value:{id:'execution'}})
function outcome(kind){
 if(kind==='reject')throw new Error('transport disconnected')
 return kind==='saved'?ok():{ok:false,error:{code:kind,message:kind}}
}
function Harness({options}){
 const [text,setText]=useState('原始输入'),[revision,setRevision]=useState(1)
 window.updateRevision=setRevision
 const payload={text,expected_revision:revision}
 const save=async requestId=>{
  window.saveCalls.push({requestId,payload:structuredClone(payload)})
  return outcome(options.save.shift()??'saved')
 }
 const readReceipt=async requestId=>{
  window.readCalls.push(requestId)
  return outcome(options.receipts.shift()??'NOT_FOUND')
 }
 const onSaved=async(id,requestId)=>{
  window.refreshCalls.push({id,requestId})
  if(options.refreshFailures>0){options.refreshFailures--;throw new Error('refresh failed')}
 }
 return React.createElement(FormPanel,{title:'回执表单',payload,save,onSaved,onCancel(){},readReceipt:options.receiptEnabled?readReceipt:undefined},
  React.createElement('label',null,'内容',React.createElement('input',{value:text,onChange:event=>setText(event.target.value)})))
}
let generation=0
window.mount=options=>{
 window.saveCalls=[];window.readCalls=[];window.refreshCalls=[]
 flushSync(()=>{
  root.render(React.createElement(Harness,{key:++generation,options:{receiptEnabled:true,save:[],receipts:[],refreshFailures:0,...options}}))
 })
}
// 使用真实结果登记组件，仅替换生命周期传输边界；不修改系统剪贴板。
window.mountConflict=({replay=false,readFailure=false,clipboardFailure=false}={})=>{
 window.saveCalls=[];window.readCalls=[];window.refreshCalls=[];window.detailCalls=[];window.copiedDrafts=[]
 const project_id='project',task_id='task'
 const execution=(id,work_epoch,state)=>({id,project_id,task_id,work_epoch,state,outcome:'SUCCESS',actor:'执行者',summary:'执行摘要'})
 const original=execution('original-execution',1,'旧执行状态文本')
 const replacement=replay?original:execution('replacement-execution',2,'新执行状态文本')
 const scope='原任务范围', task={project_id,id:task_id,revision:1,work_epoch:1,status:'IMPLEMENTED',current_execution_id:original.id,scope}
 const initial={task,snapshots:[],verifications:[],acceptances:[],executions:[original]}
 const latest={...initial,task:{...task,revision:7,work_epoch:replacement.work_epoch,status:'VERIFIED',current_execution_id:replacement.id,scope:'新任务范围'},executions:[replacement]}
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{
  if(clipboardFailure)throw new Error('clipboard not available')
  window.copiedDrafts.push(text)
 }}})
 const saves=replay?['reject','CONFLICT','saved']:['CONFLICT','saved']
 window.projectHub={flow:{
  record:async payload=>{window.saveCalls.push(structuredClone(payload));return outcome(saves.shift()??'saved')},
  recordReceipt:async payload=>{window.readCalls.push(structuredClone(payload));return outcome('NOT_FOUND')},
  detail:async payload=>{window.detailCalls.push(structuredClone(payload));return readFailure&&window.detailCalls.length===1?outcome('STORAGE_ERROR'):{ok:true,value:latest}},
 }}
 flushSync(()=>{
  root.render(React.createElement(ResultForm,{key:++generation,flow:initial,initialPurpose:'verification',onSaved:async()=>window.refreshCalls.push(true),onClose(){}}))
 })
}
`

test('result form recovers writes safely and leaves ordinary forms unchanged',{timeout:60000},async t=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const server=await createServer({
  server:{host:'127.0.0.1',port:12000,strictPort:false},logLevel:'error',
  plugins:[{
   name:'receipt-test-harness',
   resolveId(id){if(id==='/__receipt-harness.js')return '\0receipt-harness.js'},
   load(id){if(id==='\0receipt-harness.js')return harness},
   configureServer(server){
    server.middlewares.use(async(req,res,next)=>{
     if(req.url!=='/__receipt-test'){next();return}
     try{
      const html=await server.transformIndexHtml('/__receipt-test','<!doctype html><html><body><div id="root"></div><script type="module" src="/__receipt-harness.js"></script></body></html>')
      res.setHeader('Content-Type','text/html');res.end(html)
     }catch(error){next(error)}
    })
   },
  }],
 })
 let browser
 try{
  await server.listen()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto(new URL('/__receipt-test',server.resolvedUrls.local[0]).href)
  await page.waitForFunction(()=>typeof window.mount==='function').catch(error=>{throw new Error(`${error.message}; browser errors: ${errors.join('; ')}`)})
  const button=name=>page.getByRole('button',{name,exact:true})
  const input=page.getByLabel('内容',{exact:true})
  const retry=()=>button('查询或安全重试原请求').click()
  async function mount(options={}){
   await page.evaluate(options=>window.mount(options),options)
   await page.waitForFunction(()=>document.querySelector('input')?.value==='原始输入'&&!document.querySelector('input').disabled&&!document.querySelector('[role="alert"]'))
  }
  async function idle(){await page.waitForFunction(()=>!document.querySelector('button[type="button"]')?.disabled)}
  const calls=()=>page.evaluate(()=>({saves:window.saveCalls,reads:window.readCalls,refreshes:window.refreshCalls}))

  await t.test('normal save does not query receipt',async()=>{
   await mount();await button('保存').click();await page.waitForFunction(()=>window.refreshCalls.length===1);await idle()
   const state=await calls();assert.equal(state.saves.length,1);assert.equal(state.reads.length,0)
   assert.equal(state.refreshes[0].requestId,state.saves[0].requestId)
  })
  await t.test('saved result with refresh failure permits only rereading',async()=>{
   await mount({refreshFailures:1});await button('保存').click();await button('只重读已保存结果').waitFor()
   assert.equal(await input.isDisabled(),true);assert.equal(await button('已保存').isDisabled(),true)
   assert.equal(await button('查询或安全重试原请求').count(),0)
   await button('只重读已保存结果').click();await page.waitForFunction(()=>window.refreshCalls.length===2);await idle()
   assert.equal((await calls()).saves.length,1);assert.equal(await input.isDisabled(),false)
  })
  await t.test('lost response is confirmed by receipt without a second write',async()=>{
   await mount({save:['reject'],receipts:['saved']});await button('保存').click();await page.waitForFunction(()=>window.refreshCalls.length===1);await idle()
   const state=await calls();assert.equal(state.saves.length,1);assert.deepEqual(state.reads,[state.saves[0].requestId])
  })
  await t.test('NOT_FOUND allows replay with the original payload and request id',async()=>{
   await mount({save:['reject','saved'],receipts:['NOT_FOUND','NOT_FOUND']});await button('保存').click();await button('查询或安全重试原请求').waitFor()
   assert.equal(await input.isDisabled(),true)
   await button('取消编辑（不保存）').click()
   await page.getByRole('alert').filter({hasText:'有未保存的输入'}).waitFor()
   await button('继续编辑').click()
   await button('查询或安全重试原请求').waitFor()
   await page.evaluate(()=>window.updateRevision(9))
   await retry();await page.waitForFunction(()=>window.refreshCalls.length===1);await idle()
   const state=await calls();assert.equal(state.saves.length,2);assert.deepEqual(state.saves[1],state.saves[0]);assert.equal(state.saves[1].payload.expected_revision,1)
  })
  await t.test('unavailable receipt never triggers a write replay',async()=>{
   await mount({save:['STORAGE_ERROR'],receipts:['NOT_FOUND','STORAGE_ERROR','reject']});await button('保存').click();await button('查询或安全重试原请求').waitFor()
   await retry();await idle();assert.equal((await calls()).saves.length,1);assert.equal(await input.isDisabled(),true)
   await retry();await idle();assert.equal((await calls()).saves.length,1);assert.equal(await input.isDisabled(),true)
  })
  await t.test('confirmed unknown save with failed refresh switches exclusively to reread',async()=>{
   await mount({save:['reject'],receipts:['NOT_FOUND','saved'],refreshFailures:1});await button('保存').click();await button('查询或安全重试原请求').waitFor()
   await retry();await button('只重读已保存结果').waitFor();assert.equal(await button('查询或安全重试原请求').count(),0)
   await button('只重读已保存结果').click();await page.waitForFunction(()=>window.refreshCalls.length===2);await idle();assert.equal((await calls()).saves.length,1)
  })
  await t.test('explicit business rejection does not query or replay',async()=>{
   await mount({save:['BUSINESS_RULE']});await button('保存').click();await page.getByRole('alert').waitFor();await idle()
   const state=await calls();assert.equal(state.saves.length,1);assert.equal(state.reads.length,0);assert.equal(state.refreshes.length,0)
   assert.equal(await input.isDisabled(),false);assert.equal(await button('查询或安全重试原请求').count(),0)
  })
  await t.test('explicit rejection during replay unlocks editing and stops recovery',async()=>{
   await mount({save:['reject','CONFLICT'],receipts:['NOT_FOUND','NOT_FOUND']});await button('保存').click();await button('查询或安全重试原请求').waitFor()
   await retry();await page.getByRole('alert').filter({hasText:'CONFLICT'}).waitFor();await idle()
   assert.equal(await input.isDisabled(),false);assert.equal(await button('查询或安全重试原请求').count(),0);assert.equal((await calls()).saves.length,2)
  })
  async function fillConflict(options){
   await page.evaluate(options=>window.mountConflict(options),options)
   await page.getByRole('textbox',{name:/^验证范围（必填）/}).fill('草稿验证范围')
   await page.getByLabel('验证结论（必选）',{exact:true}).selectOption('PASS')
   await page.getByRole('textbox',{name:/^实际观察与验证说明（必填）/}).fill('应保留的验证输入')
   await button('保存结果记录').click()
  }
  const comparison=()=>page.getByRole('region',{name:'保存冲突重核'})
  const approve=()=>button('确认已核对，继续编辑').click()
  const execution=()=>page.getByLabel('执行记录',{exact:true})
  await t.test('result conflict keeps the draft, retries only the read, and requires selection of the new execution',async()=>{
   await fillConflict({readFailure:true,clipboardFailure:true})
   await comparison().getByText('读取最新对象失败：STORAGE_ERROR').waitFor()
   assert.equal(await button('等待重核').isDisabled(),true)
   assert.equal(await execution().inputValue(),'original-execution')
   await button('复制冲突草稿').click();await comparison().getByText('无法访问剪贴板',{exact:false}).waitFor()
   await comparison().getByText('查看草稿原文',{exact:true}).click()
   const draft=JSON.parse(await comparison().getByLabel('冲突草稿原文').inputValue())
   assert.equal(draft.form_inputs.notes,'应保留的验证输入')
   assert.equal(draft.submission.expected_revision,1)
   await button('重读最新对象').click()
   await comparison().getByText('允许修改范围',{exact:true}).waitFor()
   const text=await comparison().innerText()
   for(const value of ['原任务范围','新任务范围','original-execution','replacement-execution','已实现','已验证'])assert.ok(text.includes(value),value)
   assert.equal((await calls()).saves.length,1)
   assert.equal((await calls()).reads.length,0)
   assert.deepEqual(await page.evaluate(()=>window.detailCalls),[{project_id:'project',task_id:'task'},{project_id:'project',task_id:'task'}])
   await approve()
   assert.equal((await calls()).saves.length,1)
   assert.equal(await execution().inputValue(),'original-execution')
   assert.equal(await button('保存结果记录').isDisabled(),true)
   assert.equal(await page.getByRole('textbox',{name:/^实际观察与验证说明（必填）/}).inputValue(),'应保留的验证输入')
   const purpose=page.getByLabel('登记目的',{exact:true})
   await purpose.selectOption('execution');await purpose.selectOption('verification')
   assert.equal(await execution().inputValue(),'');assert.equal(await button('保存结果记录').isDisabled(),true)
   await execution().selectOption('replacement-execution')
   await page.getByRole('textbox',{name:/^验证范围（必填）/}).fill('已按新执行核对')
   await button('保存结果记录').click();await page.waitForFunction(()=>window.refreshCalls.length===1)
   const {saves}=await calls()
   assert.equal(saves.length,2);assert.notEqual(saves[1].request_id,draft.request_id)
   assert.equal(saves[1].expected_revision,7);assert.equal(saves[1].execution_id,'replacement-execution')
   assert.equal(saves[1].verification.state,'新执行状态文本');assert.equal(saves[1].verification.scope,'已按新执行核对')
  })
  await t.test('conflict during safe replay preserves the original write and forces explicit review before a new request',async()=>{
   await fillConflict({replay:true})
   await retry()
   await comparison().getByText('允许修改范围',{exact:true}).waitFor()
   await button('复制冲突草稿').click();await comparison().getByText('已复制冲突草稿。',{exact:true}).waitFor()
   const copied=JSON.parse((await page.evaluate(()=>window.copiedDrafts))[0])
   const before=await calls()
   assert.equal(before.saves.length,2);assert.deepEqual(before.saves[0],before.saves[1]);assert.equal(copied.request_id,before.saves[0].request_id)
   assert.equal(before.reads.length,2);assert.equal(await button('查询或安全重试原请求').count(),0)
   await approve();assert.equal((await calls()).saves.length,2)
   await button('保存结果记录').click();await page.waitForFunction(()=>window.refreshCalls.length===1)
   const {saves}=await calls()
   assert.equal(saves.length,3);assert.notEqual(saves[2].request_id,saves[0].request_id);assert.equal(saves[2].expected_revision,7)
   assert.deepEqual(saves[2].verification,saves[0].verification)
  })
  await t.test('ordinary forms keep transport errors editable but never rewrite a confirmed save after refresh failure',async()=>{
   await mount({receiptEnabled:false,save:['reject','saved'],refreshFailures:2});await button('保存').click();await page.getByRole('alert').waitFor();await idle()
   assert.equal(await input.isDisabled(),false);assert.equal(await button('查询或安全重试原请求').count(),0)
   await button('保存').click();await button('只重读已保存结果').waitFor();await idle()
   assert.equal(await input.isDisabled(),true);assert.equal(await button('已保存').isDisabled(),true)
   assert.match(await page.getByRole('alert').innerText(),/已保存.*只重读/)
   await button('只重读已保存结果').click();await button('只重读已保存结果').waitFor();await idle()
   assert.equal((await calls()).saves.length,2);assert.equal((await calls()).refreshes.length,2)
   await button('只重读已保存结果').click();await page.waitForFunction(()=>window.refreshCalls.length===3);await idle()
   const state=await calls();assert.equal(state.reads.length,0);assert.equal(state.saves.length,2);assert.equal(state.saves[0].requestId,state.saves[1].requestId)
  })
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
