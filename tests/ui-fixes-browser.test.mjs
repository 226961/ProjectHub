// 验证前三批导航、定位与摘要交互；仅替换 IPC，不启动业务数据库。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {App} from '/App.tsx'
const projects=[0,1,2,3].map(index=>({id:'p'+index,name:'长名称测试项目 '+index,goal:'',directory:null,tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE',revision:1,created_at:'',updated_at:'',current_phase_id:null,focus_task_id:null,current_phase_name:null,focus_task_title:null,phase_count:0,blocked_count:0,in_progress_count:0,new_requirement_count:1,pending_acceptance_count:1,task_count:5,regular_task_count:5,status_counts:{PLANNED:0,IN_PROGRESS:0,BLOCKED:0,IMPLEMENTED:2,VERIFIED:3,ACCEPTED:0,DEFERRED:0,CANCELLED:0},action_summary:{memory:null,blocked_tasks:[],open_issue_count:0,open_issues:[]}}))
const requirements=[{id:'new',project_id:'p0',title:'待处理需求',description:'',category:'',priority:1,status:'NEW',converted_task_id:null,revision:1,created_at:'',updated_at:''},{id:'handled',project_id:'p0',title:'已处理来源需求',description:'',category:'',priority:1,status:'HANDLED',converted_task_id:'t2',revision:1,created_at:'',updated_at:''}]
const statuses=['IMPLEMENTED','IMPLEMENTED','VERIFIED','VERIFIED','VERIFIED']
const tasks=statuses.map((status,index)=>({id:'t'+index,project_id:'p0',title:index===2?'关联来源任务':'验证任务 '+index,description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1,status,block_reason:'',resume_status:null,work_epoch:1,current_execution_id:'e'+index,revision:1,created_at:'',updated_at:''}))
const detail=project=>({action_summary:project.action_summary,project,phases:[],tasks:project.id==='p0'?tasks:[],requirements:project.id==='p0'?requirements:[],history:[],progress:{task_count:5,regular_task_count:5,status_counts:project.status_counts},phase_progress:{},unassigned_progress:{task_count:5,regular_task_count:5,status_counts:project.status_counts},pending_acceptance_task_ids:['t2','t3']})
let generation=0,pathCalls=0,closeoutSaves=0
const draft={phase_id:null,source_revision:1,previous_id:null,tasks:[],issues:[],pending_requirements:[]}
window.projectHub={
 data:{recent:async()=>({ok:true,value:[]}),git:async()=>({ok:true,value:null})},
 projects:{list:async()=>({ok:true,value:projects}),detail:async({project_id})=>({ok:true,value:detail(projects.find(p=>p.id===project_id))})},
 supervision:{detail:async()=>({ok:true,value:{reminders:[],paths:[]}}),savePath:async()=>{pathCalls++;return {ok:true,value:{id:'path'}}}},
 closeout:{list:async()=>({ok:true,value:[]}),draft:async()=>({ok:true,value:draft}),preview:async()=>({ok:true,value:{outcome:'COMPLETE',body:'预览'}}),save:async()=>{closeoutSaves++;return {ok:true,value:{id:'summary',outcome:'COMPLETE'}}}},
}
createRoot(document.getElementById('root')).render(React.createElement(App,{key:++generation}))
window.counts=()=>({pathCalls,closeoutSaves})
`

test('界面业务逻辑前三批交互',{timeout:60000},async t=>{
 const path=process.env.PROJECTHUB_PLAYWRIGHT_MODULE
 assert.ok(path,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(path).href)
 const testPage='/__ui-fixes',entry='/__ui-fixes.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'ui-fixes',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==testPage)return next();try{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(testPage,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))}catch(error){next(error)}})}}]})
 let browser
 try{
  await server.listen();const exe=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{channel:'msedge'})})
  const page=await browser.newPage();page.setDefaultTimeout(6000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto(new URL(testPage,server.resolvedUrls.local[0]).href)
  await page.getByRole('heading',{name:'项目首页',exact:true}).waitFor()
  // 「需要你关注」现在只保留队列未覆盖的「新想法待处理」一类可展开入口。
  await page.waitForFunction(()=>document.querySelectorAll('section[aria-label="需要你关注"] button[aria-expanded]').length===1).catch(async error=>{throw new Error(await page.locator('body').innerText()+'; '+error.message)})
  const button=name=>page.getByRole('button',{name,exact:true})
  const tab=name=>page.getByRole('navigation',{name:'项目导航'}).getByRole('button',{name,exact:true})
  const filter=()=>page.getByLabel('筛选需求状态',{exact:true})
  const focus=()=>page.evaluate(()=>document.activeElement?.id)
  const attention=page.locator('section[aria-label="需要你关注"]')
  const group=title=>page.locator('div').filter({has:page.locator(':scope > strong').filter({hasText:new RegExp('^'+title)})}).last()
  const requirementEntry=()=>attention.locator('div').filter({has:page.locator(':scope > strong').filter({hasText:'新想法待处理'})}).getByRole('button',{name:'长名称测试项目 0',exact:true})
  // 项目索引默认折叠，每次回到首页需重新展开才能操作项目卡。
  const openProjects=async()=>{const summary=page.locator('details[aria-label="全部项目"] > summary');if(!await page.locator('details[aria-label="全部项目"]').evaluate(el=>el.open))await summary.click()}
  await t.test('首页关注区展开收起与两个 NEW 入口',async()=>{
   const expand=attention.getByRole('button',{name:'展开全部 4 个项目',exact:true})
   assert.equal(await expand.count(),1,await attention.innerText());await expand.first().click()
   await attention.getByRole('button',{name:'长名称测试项目 3',exact:true}).first().waitFor()
   assert.equal(await attention.getByRole('button',{name:'长名称测试项目 3',exact:true}).count(),1,await attention.innerText())
   await attention.getByRole('button',{name:'收起项目',exact:true}).click()
   assert.equal(await attention.getByRole('button',{name:'长名称测试项目 3',exact:true}).count(),0)
   // 默认收起：先展开“新想法待处理”再点项目名。
   await group('新想法待处理').getByRole('button',{name:'展开全部 4 个项目',exact:true}).click()
   await requirementEntry().click();await filter().waitFor()
   assert.equal(await filter().inputValue(),'NEW');assert.equal(await page.getByRole('article',{name:'需求：待处理需求'}).count(),1)
   assert.equal(await page.getByRole('article',{name:'需求：已处理来源需求'}).count(),0)
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'项目总览',exact:true}).click()
   // 项目索引默认折叠，先展开再点项目卡内的需求入口。
   await openProjects()
   await page.getByRole('article',{name:'项目：长名称测试项目 0',exact:true}).getByRole('button',{name:'1 项待处理需求',exact:true}).click();await filter().waitFor();assert.equal(await filter().inputValue(),'NEW')
  })
  await t.test('定位仅解除必要筛选且返回保留用户选择',async()=>{
   await filter().selectOption('ALL');await tab('阶段与任务').click()
   await button('折叠清单').click()
   const sourceGroup=()=>page.locator('details[data-phase-id="NONE"]')
   assert.equal(await sourceGroup().count(),1)
   await button('阶段板').click()
   assert.equal(await page.locator('section[data-phase-id="NONE"]').count(),1)
   assert.equal(await page.locator('#task-t2').count(),1)
   await button('折叠清单').click()
   if(!await sourceGroup().evaluate(el=>el.open))await sourceGroup().locator('summary').click()
   await page.locator('#task-t2').getByRole('button',{name:'已处理来源需求',exact:true}).click()
   await filter().waitFor();await page.waitForFunction(()=>document.activeElement?.id==='requirement-handled')
   assert.equal(await filter().inputValue(),'ALL');assert.equal(await focus(),'requirement-handled')
   await filter().selectOption('HANDLED');await tab('概览').click();await tab('需求池').click()
   assert.equal(await filter().inputValue(),'HANDLED')
   await page.getByRole('article',{name:'需求：已处理来源需求'}).getByRole('button',{name:'编辑需求',exact:true}).click()
   await button('取消编辑（不保存）').click();assert.equal(await filter().inputValue(),'HANDLED')
   await tab('阶段与任务').click();await page.locator('#task-t2').getByRole('button',{name:'已处理来源需求',exact:true}).click()
   await page.waitForFunction(()=>document.activeElement?.id==='requirement-handled')
   assert.equal(await filter().inputValue(),'HANDLED')
   await filter().selectOption('NEW');await tab('阶段与任务').click()
   await page.locator('#task-t2').getByRole('button',{name:'已处理来源需求',exact:true}).click()
   await page.waitForFunction(()=>document.activeElement?.id==='requirement-handled')
   assert.equal(await filter().inputValue(),'ALL')
   await filter().selectOption('HANDLED');await tab('概览').click();await tab('需求池').click();assert.equal(await filter().inputValue(),'HANDLED')
  })
  await t.test('需补验证入口排除待验收任务并保留后续筛选',async()=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'项目总览',exact:true}).click()
   await page.getByRole('heading',{name:'项目首页',exact:true}).waitFor()
   await openProjects()
   await page.getByRole('article',{name:'项目：长名称测试项目 0',exact:true}).getByRole('button',{name:'4 项需补验证',exact:true}).click();await page.getByLabel('筛选任务状态',{exact:true}).waitFor()
   assert.equal(await page.getByLabel('筛选任务状态',{exact:true}).inputValue(),'NEEDS_VERIFICATION')
   assert.equal(await page.locator('[id^="task-"]').count(),3)
   assert.equal(await page.locator('#task-t2').count(),0)
   await page.getByLabel('筛选任务状态',{exact:true}).selectOption('ALL')
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'项目总览',exact:true}).click()
   await openProjects()
   await page.getByRole('article',{name:'项目：长名称测试项目 0',exact:true}).getByRole('button',{name:'1 项待处理需求',exact:true}).click();await tab('阶段与任务').click()
   assert.equal(await page.getByLabel('筛选任务状态',{exact:true}).inputValue(),'ALL')
  })
  await t.test('关键入口跨页取消与放弃，保存后释放保护',async()=>{
   await tab('概览').click();await page.getByText('关键入口 · 0',{exact:true}).click();await button('登记关键入口').waitFor();await button('登记关键入口').click()
   await page.getByLabel('入口名称',{exact:true}).fill('未保存入口');await tab('阶段与任务').click();await button('继续编辑').click()
   assert.equal(await page.getByLabel('入口名称',{exact:true}).inputValue(),'未保存入口')
   await tab('阶段与任务').click();await button('放弃未保存内容').click();await page.getByRole('heading',{name:'阶段路线',exact:true}).waitFor()
   await tab('概览').click();await page.getByText('关键入口 · 0',{exact:true}).click();await button('登记关键入口').click()
   await page.getByLabel('入口名称',{exact:true}).fill('测试入口');await page.getByLabel('本地相对或绝对路径',{exact:true}).fill('src')
   await button('保存入口').click();await page.getByRole('heading',{name:'规则监督',exact:true}).waitFor();assert.equal((await page.evaluate(()=>window.counts())).pathCalls,1)
   await tab('概览').click();await page.getByRole('heading',{name:'项目目标',exact:true}).waitFor()
  })
  await t.test('结项摘要草稿跨页保护',async()=>{
   await tab('资料与 Git').click();await button('生成收尾草稿').click();await page.getByRole('heading',{name:'项目结项摘要',exact:true}).waitFor()
   await page.getByLabel('实际版本',{exact:true}).fill('未保存版本');await tab('概览').click();await button('继续编辑').click()
   assert.equal(await page.getByLabel('实际版本',{exact:true}).inputValue(),'未保存版本')
   await tab('概览').click();await button('放弃未保存内容').click();await page.getByRole('heading',{name:'项目目标',exact:true}).waitFor()
   assert.equal((await page.evaluate(()=>window.counts())).closeoutSaves,0)
  })
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
