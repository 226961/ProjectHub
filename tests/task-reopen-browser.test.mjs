// 浏览器验证真实任务表单的交互；只替换 IPC，不启动桌面或业务数据库。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const harness = `
import React from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {ProjectEditor} from '/projects/Editors.tsx'
const root=createRoot(document.getElementById('root'))
let generation=0
window.mountTask=({kind='task',status='ACCEPTED',conflict=false,interrupted=false}={})=>{
 const project={id:'project',focus_task_id:null,current_phase_id:null}
 const task={id:'task',project_id:project.id,revision:1,work_epoch:3,status,resume_status:status==='BLOCKED'?'ACCEPTED':null,current_execution_id:'old-execution',title:'原任务',description:'原说明',scope:'原范围',non_goals:'',acceptance:'条件',priority:1,phase_id:null,block_reason:status==='BLOCKED'?'暂停等待':''}
 const detail={project,tasks:[task],phases:[],requirements:[],history:[]}
 const latest={...detail,tasks:[{...task,revision:7,work_epoch:4,current_execution_id:'new-execution',scope:'并发更改范围'}]}
 window.calls=[];window.reads=[];window.receipts=[];window.saved=0
 async function save(payload){
  window.calls.push(structuredClone(payload))
  if(conflict&&window.calls.length===1)return {ok:false,error:{code:'CONFLICT',message:'数据已更新'}}
  if(interrupted)throw new Error('响应中断')
  return {ok:true,value:{id:task.id}}
 }
 window.projectHub={
  projects:{saveTask:save,transitionTask:save,detail:async key=>{window.reads.push(key);return {ok:true,value:latest}}},
  receipts:{read:async key=>{window.receipts.push(key);return {ok:true,value:{id:task.id}}}},
 }
 flushSync(()=>{
  root.render(React.createElement(ProjectEditor,{key:++generation,detail,editor:{kind,item:task},onCancel(){},onSaved:async()=>++window.saved}))
 })
}
`

test('任务影响确认和重开表单',{timeout:45000},async t=>{
 const path=process.env.PROJECTHUB_PLAYWRIGHT_MODULE
 assert.ok(path,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(path).href)
 const testPage='/__task-reopen-test'
 const entry='/__task-reopen-harness.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{
  name:'task-reopen-harness',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,
  configureServer(server){server.middlewares.use(async(req,res,next)=>{
   if(req.url!==testPage)return next()
   try{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(testPage,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))}
   catch(error){next(error)}
  })},
 }]})
 let browser
 try{
  await server.listen()
  const exe=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{channel:'msedge'})})
  const page=await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto(new URL(testPage,server.resolvedUrls.local[0]).href)
  await page.waitForFunction(()=>typeof window.mountTask==='function')
  const button=name=>page.getByRole('button',{name,exact:true})
  const field=name=>page.getByLabel(name,{exact:true})
  const ack=()=>field('我已核对上述影响，并确认修改任务内容')
  const reopenAck=()=>field('我明确确认重开此已验收任务')
  const reopenReason=()=>field('已验收任务重开原因（必填）')
  const calls=()=>page.evaluate(()=>window.calls)
  const mount=options=>page.evaluate(options=>window.mountTask(options),options)
  const waitSaved=()=>page.waitForFunction(()=>window.saved===1)

  await t.test('仅元数据修改不重开已验收任务',async()=>{
   await mount({})
   await field('优先级').selectOption('2')
   assert.equal(await reopenAck().count(),0)
   await button('保存任务').click();await waitSaved()
   const [sent]=await calls()
   assert.equal(sent.data.priority,2)
   assert.equal(sent.impact_confirmed,undefined)
   assert.equal(sent.reopen_confirmed,undefined)
  })

  await t.test('正文冲突保留草稿并作废确认；重新核对后才可手动提交',async()=>{
   await mount({conflict:true})
   const scope=page.locator('label').filter({hasText:'允许修改范围'}).locator('textarea')
   await scope.fill('草稿范围')
   assert.equal(await button('保存任务').isDisabled(),true)
   await ack().check();await reopenReason().fill('需要新一轮');await reopenAck().check()
   const impact=page.getByRole('region',{name:'任务变更影响'})
   assert.match(await impact.innerText(),/old-execution.*轮次 3 → 4.*已验收 → 进行中/)
   await button('保存任务').click()
   const comparison=page.getByRole('region',{name:'保存冲突重核'})
   await comparison.getByText('任务已变化：对照提交草稿与最新任务').waitFor()
   const compared=await comparison.innerText()
   for(const text of ['草稿范围','并发更改范围','old-execution','new-execution'])assert.ok(compared.includes(text),text)
   assert.deepEqual(await page.evaluate(()=>window.reads),[{project_id:'project'}])
   await button('确认已核对，继续编辑').click()
   assert.equal(await scope.inputValue(),'草稿范围')
   assert.equal(await reopenReason().inputValue(),'需要新一轮')
   assert.equal(await ack().isChecked(),false)
   assert.equal(await reopenAck().isChecked(),false)
   assert.equal(await button('保存任务').isDisabled(),true)
   assert.equal((await calls()).length,1)
   assert.match(await impact.innerText(),/new-execution.*轮次 4 → 5/)
   await ack().check();await reopenAck().check();await button('保存任务').click();await waitSaved()
   const [old,sent]=await calls()
   assert.equal(old.expected_revision,1);assert.equal(sent.expected_revision,7)
   assert.notEqual(old.request_id,sent.request_id)
   assert.equal(sent.impact_confirmed,true);assert.equal(sent.reopen_confirmed,true)
   assert.equal(sent.data.scope,'草稿范围')
  })

  await t.test('可逆阻塞与显式离开已验收状态使用不同界面和契约',async()=>{
   await mount({kind:'task-status'})
   await field('新任务状态').selectOption('BLOCKED')
   await field('变更原因（必填）').fill('外部环境暂不可用')
   assert.equal(await reopenAck().count(),0)
   await button('确认任务状态').click();await waitSaved()
   assert.equal((await calls())[0].reopen_confirmed,undefined)
   await mount({kind:'task-status',status:'BLOCKED',conflict:true})
   await field('新任务状态').selectOption('IN_PROGRESS')
   await reopenReason().waitFor()
   assert.equal(await button('确认任务状态').isDisabled(),true)
   await reopenReason().fill('恢复开发需更新原交付');await reopenAck().check()
   await button('确认任务状态').click()
   await button('确认已核对，继续编辑').click()
   await button('等待重核').waitFor({state:'detached'})
   assert.equal(await field('新任务状态').inputValue(),'IN_PROGRESS')
   assert.equal(await reopenAck().isChecked(),false);assert.equal((await calls()).length,1)
   await reopenAck().check();await button('确认任务状态').click();await waitSaved()
   const [old,sent]=await calls()
   assert.notEqual(old.request_id,sent.request_id)
   assert.equal(sent.expected_revision,7)
   assert.equal(sent.reopen_confirmed,true);assert.equal(sent.reopen_reason,'恢复开发需更新原交付')
  })
  await t.test('普通开工提示新轮次；RESUME、同状态和已验收重开保持原语义',async()=>{
   const round=()=>page.getByRole('region',{name:'新工作轮次影响'})
   await mount({kind:'task-status',status:'PLANNED'})
   await field('新任务状态').selectOption('IN_PROGRESS')
   await round().waitFor()
   assert.match(await round().innerText(),/old-execution.*轮次 3 → 4.*原执行、验证及验收记录保留/)
   assert.equal(await reopenAck().count(),0)
   await button('确认任务状态').click();await waitSaved()
   await mount({kind:'task-status',status:'IN_PROGRESS'})
   await field('新任务状态').selectOption('IN_PROGRESS')
   assert.equal(await round().count(),0)
   await mount({kind:'task-status',status:'BLOCKED'})
   await field('新任务状态').selectOption('RESUME')
   await page.locator('textarea:not([required])').waitFor()
   assert.equal(await round().count(),0);assert.equal(await reopenAck().count(),0)
   await field('新任务状态').selectOption('IN_PROGRESS')
   await reopenAck().waitFor()
   assert.equal(await round().count(),0);assert.equal(await reopenAck().count(),1)
  })
  await t.test('状态提交响应中断后读取原请求回执',async()=>{
   await mount({kind:'task-status',status:'PLANNED',interrupted:true})
   await field('新任务状态').selectOption('IN_PROGRESS')
   await button('确认任务状态').click();await waitSaved()
   const submissions=await calls()
   assert.equal(submissions.length,1)
   assert.deepEqual(await page.evaluate(()=>window.receipts),[{
    operation:'task.transition',request_id:submissions[0].request_id,project_id:'project',task_id:'task',
   }])
  })
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
