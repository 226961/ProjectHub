import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {Overview} from '/projects/Overview.tsx'
import {ViewStateProvider} from '/ui/ViewState.tsx'
const counts={PLANNED:0,IN_PROGRESS:0,BLOCKED:1,IMPLEMENTED:0,VERIFIED:12,ACCEPTED:0,DEFERRED:0,CANCELLED:0}
const action_summary={memory:null,blocked_tasks:[],open_issue_count:0,open_issues:[]}
const projects=['a','b'].map(id=>({id,name:'项目'+id,directory:null,goal:'',tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:1,created_at:'',updated_at:'',current_phase_name:null,focus_task_title:null,phase_count:0,task_count:13,regular_task_count:13,status_counts:counts,action_summary,blocked_count:1,in_progress_count:0,new_requirement_count:0,pending_acceptance_count:1}))
const task=(pid,id,status)=>({id,project_id:pid,title:'任务'+id,description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1,status,block_reason:status==='BLOCKED'?'完整原因\\n'+'细节'.repeat(200):'',resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at:'2026-01-01'})
const details=Object.fromEntries(projects.map(p=>[p.id,{project:p,tasks:[...Array.from({length:12},(_,i)=>task(p.id,p.id+i,'VERIFIED')),task(p.id,p.id+'blocked','BLOCKED')],pending_acceptance_task_ids:[p.id+'0'],phases:[],requirements:[],history:[],action_summary,progress:{task_count:13,regular_task_count:13,status_counts:counts},phase_progress:{},unassigned_progress:{task_count:0,regular_task_count:0,status_counts:counts}}]))
window.calls=[];window.failB=true;window.delayA=false;window.opened=[]
window.projectHub={data:{recent:async()=>({ok:true,value:[]})},projects:{detail:async({project_id})=>{window.calls.push(project_id);if(window.delayA&&project_id==='a')await new Promise(r=>setTimeout(r,400));if(window.failB&&project_id==='b')return {ok:false,error:{code:'STORAGE_ERROR',message:'读取故障'}};return {ok:true,value:details[project_id]}}}}
createRoot(document.getElementById('root')).render(React.createElement(ViewStateProvider,null,React.createElement(Overview,{projects,onCreate:()=>{},onOpen:(...args)=>window.opened.push(args)})))
`

test('处置队列真实交互、失败重试、分页和请求竞态',{timeout:60000},async()=>{
 const path=process.env.PROJECTHUB_PLAYWRIGHT_MODULE
 assert.ok(path,'需要 PROJECTHUB_PLAYWRIGHT_MODULE')
 const {chromium}=await import(pathToFileURL(path).href)
 const route='/__attention',entry='/__attention.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'attention-harness',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==route)return next();try{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(route,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))}catch(error){next(error)}})}}]})
 let browser
 try{
  await server.listen()
  const executablePath=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{channel:'msedge'})})
  const page=await browser.newPage({viewport:{width:760,height:620}});page.setDefaultTimeout(8000)
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.goto(new URL(route,server.resolvedUrls.local[0]).href)
  const button=name=>page.getByRole('button',{name,exact:true}),select=name=>page.getByLabel(name,{exact:true})
  // 首页默认即处置队列，挂载后立即按项目加载详情。
  await page.getByText('结果不完整，以下项目读取失败').waitFor()
  assert.match(await page.getByRole('alert').innerText(),/项目b：读取故障/)
  await page.evaluate(()=>window.failB=false)
  await button('重试 项目b').click()
  await page.getByText('符合条件 26 项').waitFor()
  const ids1=await page.locator('section[aria-label="处置队列"] article h3').allTextContents()
  await button('下一页').click()
  const ids2=await page.locator('section[aria-label="处置队列"] article h3').allTextContents()
  assert.equal(new Set([...ids1,...ids2]).size,20)
  await select('队列类别').selectOption('BLOCKED')
  await page.getByText('符合条件 2 项').waitFor()
  const queue=page.locator('section[aria-label="处置队列"]')
  assert.equal((await queue.innerText()).match(/细节/g).length,400)
  const firstRow=queue.locator('article').first()
  const layout=await firstRow.evaluate(row=>{
   const reason=Array.from(row.querySelectorAll('p')).find(node=>node.textContent?.startsWith('阻塞原因'))
   const button=row.querySelector(':scope > button')
   if(!reason||!button)throw new Error('队列行缺少阻塞原因或操作按钮')
   const reasonStyle=getComputedStyle(reason),buttonStyle=getComputedStyle(button)
   const reasonRect=reason.getBoundingClientRect(),buttonRect=button.getBoundingClientRect()
   return {reasonText:reason.textContent,reasonHeight:reasonRect.height,lineHeight:Number.parseFloat(reasonStyle.lineHeight),buttonWidth:buttonRect.width,buttonHeight:buttonRect.height,buttonWhiteSpace:buttonStyle.whiteSpace,rowClientWidth:row.clientWidth,rowScrollWidth:row.scrollWidth}
  })
  assert.equal(layout.reasonText,`阻塞原因：完整原因\n${'细节'.repeat(200)}`)
  assert.ok(layout.reasonHeight>layout.lineHeight,'长阻塞原因应自然换行')
  assert.ok(layout.buttonWidth>=70,'打开任务按钮应保留独立横向空间')
  assert.ok(layout.buttonHeight<=layout.lineHeight+16,'打开任务按钮文字应保持横排')
  assert.equal(layout.buttonWhiteSpace,'nowrap')
  assert.ok(layout.rowScrollWidth<=layout.rowClientWidth,'队列行不应产生横向溢出')
  await firstRow.getByRole('button',{name:/打开任务/}).click()
  assert.deepEqual(await page.evaluate(()=>window.opened[0]),['a',undefined,{kind:'task',id:'ablocked'}])
  await page.evaluate(()=>window.delayA=true)
  await select('队列项目').selectOption('a')
  await select('队列项目').selectOption('b')
  await page.getByText('符合条件 1 项').waitFor()
  await page.waitForTimeout(550)
  assert.equal(await page.locator('section[aria-label="处置队列"] article h3').innerText(),'任务bblocked')
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
