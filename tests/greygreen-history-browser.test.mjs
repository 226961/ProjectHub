// 隔离浏览器只验证展示和交互，不连接桌面进程或业务数据。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {ExecutionHistoryLayout} from '/lifecycle/ExecutionHistoryLayout.tsx'
import {InspectorWorkspace} from '/lifecycle/TaskInspector.tsx'
const root=createRoot(document.getElementById('root'))
const task={id:'task',project_id:'project',work_epoch:2,current_execution_id:'current'}
const anchorChildren=React.createElement('div',null,Array.from({length:18},(_,index)=>React.createElement('article',{key:index,id:index===17?'bottom-history-anchor':undefined,style:{height:'150px',borderBottom:'1px solid #ccc'}},'历史记录 '+index)))
window.drawAnchor=()=>root.render(React.createElement(InspectorWorkspace,{inspector:null},anchorChildren))
window.activateAnchor=()=>{const anchor=document.getElementById('bottom-history-anchor');const inspectorClass=[...document.styleSheets].flatMap(sheet=>{try{return [...sheet.cssRules].map(rule=>rule.cssText)}catch{return []}}).find(rule=>rule.includes('._anchored_')&&rule.includes(' ._inspector_'))?.match(/\.(_inspector_[a-z0-9_]+)/)?.[1];root.render(React.createElement(InspectorWorkspace,{anchor,inspector:React.createElement('aside',{className:inspectorClass, 'aria-label':'任务检验舱',style:{height:'240px'}},'检验舱')},anchorChildren))}
window.resizeInspector=()=>{document.querySelector('[aria-label="任务检验舱"]').style.height='240px'}
window.growInspector=()=>{document.querySelector('[aria-label="任务检验舱"]').style.height='320px'}
window.activateMissingAnchor=()=>{const anchor=document.createElement('article');const inspectorClass=[...document.styleSheets].flatMap(sheet=>{try{return [...sheet.cssRules].map(rule=>rule.cssText)}catch{return []}}).find(rule=>rule.includes('._anchored_')&&rule.includes(' ._inspector_'))?.match(/\.(_inspector_[a-z0-9_]+)/)?.[1];root.render(React.createElement(InspectorWorkspace,{anchor,inspector:React.createElement('aside',{className:inspectorClass,'aria-label':'任务检验舱',style:{height:'240px'}},'检验舱')},anchorChildren))}
const make=(id,work_epoch,created_at)=>({id,work_epoch,created_at,project_id:'project',task_id:'task',actor:'人工',outcome:'SUCCESS',summary:'摘要 '+id,state:'状态',snapshot_id:null})
let records=[make('latest',2,'2026-11-23'),make('current',2,'2026-11-22'),make('old2',1,'2026-11-21'),make('old1',1,'2026-11-20')]
let target='current'
window.draw=()=>root.render(React.createElement(ExecutionHistoryLayout,{task,executions:records,targetExecutionId:target,renderExecution:e=>React.createElement('label',null,'来源 '+e.id,React.createElement('input',{'aria-label':'输入 '+e.id}))}))
window.setTarget=value=>{target=value;window.draw()}
window.removeRecord=id=>{records=records.filter(e=>e.id!==id);window.draw()}
window.draw()
`

test('执行选择、对照、重新渲染与焦点保持',{timeout:60000},async()=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'请设置 PROJECTHUB_PLAYWRIGHT_MODULE')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const server=await createServer({server:{host:'127.0.0.1',port:12000},logLevel:'error',plugins:[{
  name:'greygreen-history-test',resolveId(id){if(id==='/__greygreen-history.js')return '\0greygreen-history'},load(id){if(id==='\0greygreen-history')return harness},
  configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!=='/__greygreen-history')return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__greygreen-history','<!doctype html><div id="root"></div><script type="module" src="/__greygreen-history.js"></script>'))})},
 }]})
 let browser
 try{
  await server.listen()
  const {port}=server.httpServer.address()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage({viewport:{width:1280,height:620}})
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto('http://127.0.0.1:'+port+'/__greygreen-history')
  const select=page.getByLabel('选择执行')
  await select.waitFor()
  assert.equal(await select.inputValue(),'current')
  assert.equal(await page.locator('[data-execution-id]').count(),1)
  await page.getByRole('button',{name:'对照上一轮'}).click()
  assert.equal(await page.getByLabel('上一轮对照执行').inputValue(),'old2')
  await page.getByLabel('上一轮对照执行').selectOption('old1')
  assert.match(await page.getByRole('region',{name:'轮次对照'}).innerText(),/摘要 old1/)
  await select.selectOption('latest')
  await page.getByLabel('输入 latest').fill('保持输入')
  await page.evaluate(()=>window.draw())
  assert.equal(await select.inputValue(),'latest')
  assert.equal(await page.getByLabel('输入 latest').inputValue(),'保持输入')
  assert.equal(await page.getByLabel('输入 latest').evaluate(el=>el===document.activeElement),true)
  await select.selectOption('old2')
  await page.getByText('没有更早轮次的执行记录。').waitFor()
  await page.evaluate(()=>window.removeRecord('old2'))
  await page.getByRole('alert').filter({hasText:'所选执行已不存在'}).waitFor()
  assert.equal(await page.locator('[data-execution-id]').count(),0)
  await page.evaluate(()=>window.setTarget('missing'))
  await page.getByRole('alert').filter({hasText:'目标执行不存在或不属于该任务'}).waitFor()
  await page.evaluate(()=>window.drawAnchor())
  await page.locator('#bottom-history-anchor').waitFor()
  await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight))
  await page.evaluate(()=>window.activateAnchor())
  await page.waitForFunction(()=>{
   const anchor=document.getElementById('bottom-history-anchor'),inspector=document.querySelector('[aria-label="任务检验舱"]')
   return anchor&&inspector&&Math.abs(anchor.getBoundingClientRect().top-inspector.getBoundingClientRect().top)<2
  })
  const aligned=await page.evaluate(()=>({anchor:document.getElementById('bottom-history-anchor')?.getBoundingClientRect().top,inspector:document.querySelector('[aria-label="任务检验舱"]')?.getBoundingClientRect().top,position:getComputedStyle(document.querySelector('[aria-label="任务检验舱"]')).position,scrollY:window.scrollY}))
  assert.equal(aligned.position,'relative')
  assert.ok(aligned.scrollY>0)
  const beforeScroll=await page.evaluate(()=>window.scrollY)
  await page.evaluate(()=>window.scrollBy(0,-120))
  await page.waitForTimeout(100)
  const afterScroll=await page.evaluate(()=>{
   const anchor=document.getElementById('bottom-history-anchor'),inspector=document.querySelector('[aria-label="任务检验舱"]')
   return {scrollY:window.scrollY,anchorTop:anchor?.getBoundingClientRect().top,inspectorTop:inspector?.getBoundingClientRect().top}
  })
  assert.equal(afterScroll.scrollY,beforeScroll-120)
  assert.ok(Math.abs((afterScroll.anchorTop??0)-(afterScroll.inspectorTop??0))<2)
  await page.evaluate(()=>window.growInspector())
  await page.waitForFunction(()=>{
   const anchor=document.getElementById('bottom-history-anchor'),inspector=document.querySelector('[aria-label="任务检验舱"]')
   return anchor&&inspector&&Math.abs(anchor.getBoundingClientRect().top-inspector.getBoundingClientRect().top)<2&&inspector.getBoundingClientRect().height===320
  })
  await page.evaluate(()=>window.activateMissingAnchor())
  await page.waitForTimeout(100)
  assert.deepEqual(await page.evaluate(()=>window.scrollY),afterScroll.scrollY)
  await page.setViewportSize({width:760,height:620})
  const narrow=await page.evaluate(()=>({position:getComputedStyle(document.querySelector('[aria-label="任务检验舱"]')).position,scrollY:window.scrollY}))
  assert.equal(narrow.position,'static')
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
