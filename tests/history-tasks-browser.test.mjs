// Run with PROJECTHUB_PLAYWRIGHT_MODULE pointing at an existing playwright-core ESM entry.
// This keeps the app dependency list unchanged and never starts Tauri or a database.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

test('history task tabs retain filters and return position, ignore races, and open full chains', {timeout:60000}, async()=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'Set PROJECTHUB_PLAYWRIGHT_MODULE to an existing playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const server=await createServer({server:{host:'127.0.0.1',port:12000,strictPort:false},logLevel:'error'})
 let browser
 try {
  await server.listen()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(10000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(()=>{
   const at='2026-11-11T00:00:00.000Z',pid='12345678-1234-4234-8234-123456789abc',other='12345678-1234-4234-8234-123456789abd',phaseId='12345678-1234-4234-8234-123456789abe'
   const phaseProgress={task_count:60,regular_task_count:60,status_counts:{PLANNED:0,IN_PROGRESS:0,BLOCKED:0,IMPLEMENTED:0,VERIFIED:0,ACCEPTED:60,DEFERRED:0,CANCELLED:0}}
   const projectProgress={...phaseProgress,task_count:61,status_counts:{...phaseProgress.status_counts,CANCELLED:1}}
   const emptyProgress={task_count:0,regular_task_count:0,status_counts:{...phaseProgress.status_counts,ACCEPTED:0}}
   const actionSummary={memory:null,blocked_tasks:[],open_issue_count:0,open_issues:[]}
   const project={action_summary:actionSummary,id:pid,name:'归档项目',directory:null,goal:'目标',tech_stack:'React',version:'1',tags:[],priority:1,status:'ARCHIVED',current_phase_id:null,focus_task_id:null,revision:1,created_at:at,updated_at:at,current_phase_name:null,focus_task_title:null,phase_count:1,...projectProgress,blocked_count:0,in_progress_count:0,new_requirement_count:0,pending_acceptance_count:0}
   const projects=[project,{...project,id:other,name:'其他项目',...emptyProgress}]
   const tasks=Array.from({length:60},(_,i)=>({id:`task-${i}`,project_id:pid,phase_id:phaseId,title:`历史任务 ${i}`,description:'任务说明',scope:'完整范围',non_goals:'',acceptance:'人工验收',priority:1,status:'ACCEPTED',block_reason:'',resume_status:null,revision:1,created_at:at,updated_at:at,work_epoch:2,current_execution_id:`current-${i}`,project_name:project.name,phase_name:'历史阶段'}))
   const cancelled={...tasks[0],id:'cancelled',phase_id:null,phase_name:null,status:'CANCELLED',title:'没有执行的取消任务',current_execution_id:null}
   const executions=tasks.map(task=>({id:`execution-${task.id}`,project_id:pid,task_id:task.id,work_epoch:1,actor:'人工',outcome:'FAILED',summary:'旧失败',state:'v1',snapshot_id:null,created_at:at,project_name:project.name,task_title:task.title,task_status:task.status,current_work_epoch:2,current_execution_id:task.current_execution_id}))
   window.historyCalls=[];window.phaseCalls=[];window.rejectTaskSearch=false;window.rejectPhaseRead=false;window.delayPhaseRead=false
   const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),ok=value=>({ok:true,value}),fail=message=>({ok:false,error:{code:'STORAGE_ERROR',message}})
   window.__TAURI__={core:{invoke:async(command,{channel,input})=>{
    if(command!=='project_hub_invoke')throw new Error('Unexpected native command')
    window.historyCalls.push({channel,input})
    if(channel==='projects:list')return ok(projects)
    if(channel==='projects:detail'){
     window.phaseCalls.push(input.project_id)
     if(window.rejectPhaseRead)return fail('阶段读取失败')
     if(window.delayPhaseRead&&input.project_id===pid)await sleep(200)
     const selected=projects.find(p=>p.id===input.project_id)
     const archived=input.project_id===pid,selectedPhase=archived?phaseId:'other-phase'
     return ok({action_summary:actionSummary,project:selected,phases:[{id:selectedPhase,project_id:input.project_id,name:archived?'历史阶段':'其他阶段',goal:'',position:0,revision:1,created_at:at,updated_at:at}],tasks:archived?[...tasks,cancelled]:[],requirements:[],history:[],progress:archived?projectProgress:emptyProgress,phase_progress:{[selectedPhase]:archived?phaseProgress:emptyProgress},unassigned_progress:archived?{...emptyProgress,task_count:1,status_counts:{...emptyProgress.status_counts,CANCELLED:1}}:emptyProgress,pending_acceptance_task_ids:[]})
    }
    if(channel==='history:tasks'){
     if(input.keyword==='slow')await sleep(200)
     if(input.keyword==='old failure'){await sleep(200);return fail('迟到查询失败')}
     if(window.rejectTaskSearch)return fail('任务查询失败')
     let items=[...tasks,cancelled]
     if(input.project_id)items=items.filter(t=>t.project_id===input.project_id)
     if(input.phase_id)items=items.filter(t=>t.phase_id===input.phase_id)
     if(input.status)items=items.filter(t=>t.status===input.status)
     if(input.keyword==='slow'||input.keyword==='fast')items=[{...cancelled,title:input.keyword==='slow'?'迟到旧结果':'当前新结果'}]
     else if(input.keyword)items=items.filter(t=>t.title.includes(input.keyword)||t.description.includes(input.keyword))
     const total=items.length,start=(input.page-1)*input.page_size
     return ok({items:items.slice(start,start+input.page_size),total,page:input.page,page_size:input.page_size})
    }
    if(channel==='history:executions'||channel==='history:pending-acceptance'){
     let items=channel==='history:executions'?executions:[]
     if(input.keyword)items=items.filter(e=>e.task_title.includes(input.keyword)||e.summary.includes(input.keyword))
     return ok({items:items.slice((input.page-1)*input.page_size,input.page*input.page_size),total:items.length,page:input.page,page_size:input.page_size})
    }
    if(channel==='flow:detail'){
     const task=[...tasks,cancelled].find(t=>t.id===input.task_id)
     return ok({task,executions:task.id==='cancelled'?[]:[{...executions[0],task_id:task.id,id:`old-${task.id}`,summary:'旧执行失败'}, {...executions[0],task_id:task.id,id:task.current_execution_id,work_epoch:2,outcome:'SUCCESS',summary:'新执行成功'}],snapshots:[],verifications:[],acceptances:[]})
    }
    throw new Error(`Unexpected native channel: ${channel}`)
   }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const button=name=>page.getByRole('button',{name,exact:true}),select=name=>page.getByLabel(name,{exact:true})
  async function ready(label){await page.getByRole('region',{name:label,exact:true}).waitFor()}
  const openHistory=()=>button('执行历史').first().click()
  const taskTab=()=>button('历史任务').evaluate(element=>element.click())
  const scrollContent=top=>page.locator('#content').evaluate((element,value)=>{element.scrollTop=value},top)
  const contentScroll=()=>page.locator('#content').evaluate(element=>element.scrollTop)
  await openHistory();await ready('执行查询结果')
  await select('历史关键词').fill('历史任务');await ready('执行查询结果')
  await scrollContent(500);assert.ok(await contentScroll()>400)
  await button('待验收').evaluate(element=>element.click());await ready('待验收查询结果')
  await button('执行历史').last().evaluate(element=>element.click());await ready('执行查询结果')
  await page.waitForTimeout(60);assert.ok(await contentScroll()>400,'execution-tab scroll must survive switching to pending')
  await taskTab();await ready('历史任务查询结果')
  assert.equal(await select('历史关键词').inputValue(),'')
  assert.equal(await page.getByRole('textbox',{name:'历史开始日期'}).count(),0)
  await button('执行历史').last().evaluate(element=>element.click());await ready('执行查询结果')
  assert.equal(await select('历史关键词').inputValue(),'历史任务')
  await page.waitForTimeout(60);assert.ok(await contentScroll()>400,'execution-tab scroll must survive switching tabs')
  await taskTab();await ready('历史任务查询结果')
  await select('筛选历史项目').selectOption('12345678-1234-4234-8234-123456789abc')
  await select('筛选历史阶段').getByRole('option',{name:'历史阶段',exact:true}).waitFor({state:'attached'})
  await select('筛选历史阶段').selectOption('12345678-1234-4234-8234-123456789abe')
  await select('筛选历史任务状态').selectOption('ACCEPTED')
  await select('历史每页条数').selectOption('25');await ready('历史任务查询结果')
  await button('下一页').click();await ready('历史任务查询结果')
  assert.equal(await page.getByText('第 2 页 / 共 3 页',{exact:true}).count(),1)
  await scrollContent(600)
  const openChain=button('查看完整执行链').first()
  await openChain.scrollIntoViewIfNeeded()
  const scroll=await contentScroll()
  assert.ok(scroll>0,'打开执行链前列表应已滚动')
  await openChain.click();await ready('执行历史')
  const chain=page.getByRole('region',{name:'执行历史',exact:true})
  const execution=chain.getByLabel('选择执行')
  const selected=await execution.inputValue()
  const oldId=selected.replace('current-','old-task-')
  assert.ok(selected.startsWith('current-'))
  assert.equal(await chain.locator('details[data-execution-id][open]').count(),1)
  assert.equal(await chain.locator('details[data-execution-id]').getAttribute('data-execution-id'),selected)
  assert.match(await chain.locator('details[data-execution-id]').innerText(),/新执行成功/)
  await execution.selectOption(oldId)
  assert.equal(await chain.locator('details[data-execution-id]').getAttribute('data-execution-id'),oldId)
  assert.match(await chain.locator('details[data-execution-id]').innerText(),/旧执行失败/)
  assert.equal(await page.getByText(/已定位指定执行/).count(),0)
  const beforeClose=await contentScroll()
  await button('关闭检验舱').click();await ready('历史任务查询结果');await page.waitForTimeout(60)
  assert.equal(await select('筛选历史阶段').inputValue(),'12345678-1234-4234-8234-123456789abe')
  assert.equal(await select('筛选历史任务状态').inputValue(),'ACCEPTED')
  assert.equal(await page.getByText('第 2 页 / 共 3 页',{exact:true}).count(),1)
  const returnedScroll=await contentScroll()
  // 检验舱与列表共用滚动容器；打开或操作时允许滚到可见位置，关闭不应重置当前列表位置。
  assert.ok(Math.abs(returnedScroll-beforeClose)<3,`关闭前=${beforeClose}, 关闭后=${returnedScroll}`)
  await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='查看完整执行链')
  await select('筛选历史项目').selectOption('12345678-1234-4234-8234-123456789abd');await ready('历史任务查询结果')
  assert.equal(await select('筛选历史阶段').inputValue(),'')
  assert.equal(await page.getByText('第 1 页 / 共 1 页',{exact:true}).count(),1)
  await button('清空筛选').click();await ready('历史任务查询结果')
  await select('历史关键词').fill('slow');await page.waitForFunction(()=>window.historyCalls.some(c=>c.channel==='history:tasks'&&c.input.keyword==='slow'))
  await select('历史关键词').fill('fast');await ready('历史任务查询结果');await page.waitForTimeout(240)
  assert.equal(await page.getByText(/当前新结果/).count(),1);assert.equal(await page.getByText(/迟到旧结果/).count(),0)
  await select('历史关键词').fill('old failure');await page.waitForFunction(()=>window.historyCalls.some(c=>c.channel==='history:tasks'&&c.input.keyword==='old failure'))
  await select('历史关键词').fill('fast');await ready('历史任务查询结果');await page.waitForTimeout(240)
  assert.equal(await page.getByRole('alert').count(),0)
  await page.evaluate(()=>{window.rejectTaskSearch=true});await select('历史关键词').fill('fail');await button('重试查询').waitFor()
  assert.equal(await select('历史关键词').inputValue(),'fail')
  await page.evaluate(()=>{window.rejectTaskSearch=false});await button('重试查询').click();await ready('历史任务查询结果')
  await button('清空筛选').click();await ready('历史任务查询结果');await select('筛选历史任务状态').selectOption('CANCELLED');await ready('历史任务查询结果')
  await button('查看完整执行链').click();await ready('执行历史')
  assert.equal(await page.getByText('尚无执行记录。',{exact:true}).count(),1)
  await button('关闭检验舱').click();await ready('历史任务查询结果')
  const calls=await page.evaluate(()=>window.historyCalls.filter(c=>c.channel==='history:tasks'))
  assert.ok(calls.length>10)
  for(const {input} of calls)assert.deepEqual(Object.keys(input).sort(),['keyword','page','page_size','phase_id','project_id','status'])
  assert.deepEqual(errors,[])
 } finally {await browser?.close();await server.close()}
})
