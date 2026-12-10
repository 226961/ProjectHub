import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {App} from '/App.tsx'
import {DecisionsPanel} from '/projects/Decisions.tsx'
import {Shell} from '/ui/Shell.tsx'

const counts={PLANNED:0,IN_PROGRESS:0,BLOCKED:0,DEFERRED:0,CANCELLED:0,IMPLEMENTED:1,VERIFIED:1,ACCEPTED:0}
const action_summary={memory:{next_step:'核对恢复草稿',updated_at:'2026-11-23T00:00:00Z'},blocked_tasks:[],open_issue_count:0,open_issues:[]}
const makeTask=(project_id,id,title,status='VERIFIED')=>({id,project_id,phase_id:'phase-'+project_id,title,description:'说明',scope:'范围',non_goals:'禁止范围',acceptance:'验收条件',priority:1,status,block_reason:'',resume_status:null,revision:1,created_at:'2026-11-23T00:00:00Z',updated_at:'2026-11-23T00:00:00Z',work_epoch:2,current_execution_id:'execution-'+id})
const projects=['a','b','c'].map((id,index)=>({id,name:'项目'+id,directory:null,goal:'目标'+id,tech_stack:'React',version:'1',tags:[],priority:index,status:'ACTIVE',current_phase_id:'phase-'+id,focus_task_id:'task-'+id,revision:1,created_at:'2026-11-23T00:00:00Z',updated_at:'2026-11-23T00:00:00Z',current_phase_name:'阶段 '+id,focus_task_title:'任务'+id,phase_count:1,task_count:1,regular_task_count:1,status_counts:counts,action_summary,blocked_count:0,in_progress_count:0,new_requirement_count:0,pending_acceptance_count:id==='a'?1:0}))
const tasks={a:[makeTask('a','task-a','任务a','VERIFIED')],b:[makeTask('b','task-b','任务b','VERIFIED')],c:[{...makeTask('c','task-c','组合任务','IN_PROGRESS'),current_execution_id:null}]}
const details=Object.fromEntries(projects.map(project=>[project.id,{project,tasks:tasks[project.id],phases:[{id:'phase-'+project.id,project_id:project.id,name:'阶段 '+project.id,goal:'阶段目标',position:0,revision:1,created_at:'',updated_at:''}],requirements:[],history:[],action_summary,progress:{task_count:1,regular_task_count:1,status_counts:counts},phase_progress:{['phase-'+project.id]:{task_count:1,regular_task_count:1,status_counts:counts}},unassigned_progress:{task_count:0,regular_task_count:0,status_counts:counts},pending_acceptance_task_ids:project.id==='a'?['task-a']:[]}]))
const flow=(projectId,taskId,ready=true)=>{const task=details[projectId].tasks[0];const executions=task.current_execution_id?[{id:task.current_execution_id,project_id:projectId,task_id:taskId,work_epoch:2,actor:'测试',outcome:'SUCCESS',summary:'成功执行',state:'已实现',snapshot_id:null,created_at:'2026-11-23T00:00:00Z'},...(projectId==='a'?[historyExecution]:[])]:[];return {task,snapshots:savedSnapshot?[savedSnapshot]:[],executions,verifications:[],acceptances:[],coverage:{work_epoch:2,execution_id:task.current_execution_id,task_scope:'范围',declared_scopes:[],full_pass_ids:ready?['verification-'+taskId]:[],unresolved_failure_ids:[],ready,missing:ready?[]:['缺少全范围验证']}}}
const historyExecution={id:'old-execution',project_id:'a',task_id:'task-a',work_epoch:1,actor:'历史测试',outcome:'FAILED',summary:'历史执行摘要',state:'旧状态',snapshot_id:null,created_at:'2026-11-22T00:00:00Z',project_name:'项目a',task_title:'任务a',task_status:'VERIFIED',current_work_epoch:2,current_execution_id:'execution-task-a'}
let qualification=true,savedSnapshot=null,snapshotSaveCalls=0,recordCalls=0,recordPayload=null,blockedProjectReads=null
let blockedDraft=null,failRestoredProjectRead=false
window.rejectHistoryTasks=true
const gate=()=>{let resolve,reject;const promise=new Promise((res,rej)=>{resolve=res;reject=rej});return {promise,resolve,reject}}
window.mock={calls:[],projectReadBlocked:false,qualification(value){qualification=value;details.a.pending_acceptance_task_ids=value?['task-a']:[]},
 holdDraft(){blockedDraft=gate()},
 releaseDraft(){blockedDraft.resolve();blockedDraft=null},
 holdProjectReads(){blockedProjectReads=gate();this.projectReadBlocked=false},releaseProjectReadFailure(){const current=blockedProjectReads;blockedProjectReads=null;current?.reject(new Error('模拟项目回读失败'))},snapshotSaveCount(){return snapshotSaveCalls},recordCount(){return recordCalls},recordPayload(){return recordPayload},reset(){this.calls=[];savedSnapshot=null;snapshotSaveCalls=0;recordCalls=0;recordPayload=null;blockedProjectReads=null;this.projectReadBlocked=false}}
window.projectHub={
 data:{recent:async()=>({ok:true,value:[]}),
  chooseRestore:async()=>({ok:true,value:{token:'preview',directory:'D:/fixture',replaces:'替换数据',manifest:{format:2,references:{count:80},created_at:'2026-12-09T00:00:00Z',app_version:'test',schema_version:12}}}),
  restore:async()=>{
   projects.splice(0,projects.length,projects[1])
   failRestoredProjectRead=true
   return {ok:true,value:{recovery_directory:'D:/fixture/recovery'}}
  },
 },
 projects:{list:async()=>{
  if(failRestoredProjectRead){
   failRestoredProjectRead=false
   return {ok:false,error:{code:'STORAGE_ERROR',message:'恢复后的项目列表读取失败'}}
  }
  const current=blockedProjectReads
  if(current){window.mock.projectReadBlocked=true;try{await current.promise}finally{if(blockedProjectReads===current)blockedProjectReads=null;window.mock.projectReadBlocked=false}}
  return {ok:true,value:projects}
 },detail:async({project_id})=>{window.mock.calls.push('detail:'+project_id);return {ok:true,value:{...details[project_id],pending_acceptance_task_ids:project_id==='a'&&qualification?['task-a']:[]}}},saveProject:async()=>({ok:true,value:{id:'new'}}),savePhase:async()=>({ok:true,value:{id:'phase'}}),saveTask:async()=>({ok:true,value:{id:'task'}}),setProjectStatus:async()=>({ok:true,value:{id:'project'}}),setMainline:async()=>({ok:true,value:{id:'mainline'}}),transitionTask:async()=>({ok:true,value:{id:'task'}})},
 flow:{detail:async({project_id,task_id})=>{window.mock.calls.push('flow:'+project_id+':'+task_id);return {ok:true,value:flow(project_id,task_id,project_id==='c'?false:qualification)}},draft:async()=>{await blockedDraft?.promise;return {ok:true,value:'任务草稿'}},saveSnapshot:async input=>{snapshotSaveCalls+=1;if(!savedSnapshot)savedSnapshot={id:'snapshot',project_id:input.project_id,task_id:input.task_id,created_at:'2026-11-24T00:00:00Z',template_version:'test',body:input.body};return {ok:true,value:{id:'snapshot'}}},copySnapshot:async()=>({ok:true,value:null}),exportSnapshot:async()=>({ok:true,value:true}),copyReferences:async()=>({ok:true,value:null}),record:async input=>{
  recordCalls+=1;recordPayload=input
  if(input.project_id==='c')tasks.c[0]={...tasks.c[0],revision:7,status:'ACCEPTED'}
  return {ok:true,value:{id:'receipt'}}
 },recordReceipt:async()=>({ok:true,value:{id:'receipt'}}),saveGitBaseline:async()=>({ok:true,value:{id:'git'}}),compareGit:async()=>({ok:true,value:{message:'',diff:null}}),linkCommit:async()=>({ok:true,value:{id:'link'}}),relateVerification:async()=>({ok:true,value:{id:'relation'}}),observeGit:async()=>({ok:true,value:{kind:'UNKNOWN',message:'',token:null,reviewed:null,current:{kind:'UNKNOWN',commit:null,branch:null,dirty:null,checked_at:'',files:[],summary:{files:0,truncated:false}}}}),reviewGit:async()=>({ok:true,value:{id:'review'}}),pickFingerprint:async()=>({ok:true,value:null}),recheckFingerprint:async()=>({ok:true,value:{kind:'NO_BASELINE',current:{status:'',sha256:null,size_bytes:null,modified_at:null,checked_at:''}}})},
 history:{executions:async()=>({ok:true,value:{items:[historyExecution],total:1,page:1,page_size:50}}),pendingAcceptance:async()=>({ok:true,value:{items:[historyExecution],total:1,page:1,page_size:50}}),tasks:async()=>window.rejectHistoryTasks
  ?{ok:false,error:{code:'STORAGE_ERROR',message:'历史任务读取失败'}}
  :{ok:true,value:{items:[{...tasks.a[0],project_name:'项目a',phase_name:'阶段 a'}],total:1,page:1,page_size:50}}},
 receipts:{read:async({operation})=>({ok:true,value:{id:operation==='snapshot.save'?'snapshot':'receipt',execution_id:'execution-task-a',verification_id:null,acceptance_id:null,task_revision:1}})},
 context:{draft:async()=>({ok:true,value:{body:'恢复草稿',generated_at:'2026-11-23T00:00:00Z',source_refs:[],source_revision:1}}),list:async()=>({ok:true,value:[]}),detail:async()=>({ok:true,value:null}),save:async()=>({ok:true,value:{id:'context'}}),copy:async()=>({ok:true,value:null}),export:async()=>({ok:true,value:true})},
 memory:{sessions:async()=>({ok:true,value:[]}),detail:async()=>({ok:true,value:{memory:null,issues:[]}}),save:async()=>({ok:true,value:{id:'memory'}}),saveIssue:async()=>({ok:true,value:{id:'issue'}}),saveSession:async()=>({ok:true,value:{id:'session'}}),copySessionReference:async()=>({ok:true,value:null})},
 decisions:{list:async()=>({ok:true,value:[]}),detail:async()=>({ok:true,value:null}),save:async()=>({ok:true,value:{id:'decision'}})},
 requirements:{save:async()=>({ok:true,value:{id:'requirement'}}),transition:async()=>({ok:true,value:{id:'requirement'}}),convert:async()=>({ok:true,value:{id:'task'}})},
 system:{getStatus:async()=>({ok:true,value:{}})},supervision:{detail:async()=>({ok:true,value:{reminders:[],paths:[]}}),savePath:async()=>({ok:true,value:null}),checkPath:async()=>({ok:true,value:null})},settings:{getStartupNote:async()=>({ok:true,value:''}),setStartupNote:async()=>({ok:true,value:null})},transfer:{export:async()=>({ok:true,value:true}),pick:async()=>({ok:true,value:null}),confirm:async()=>({ok:true,value:null}),receipt:async()=>({ok:true,value:null})},closeout:{draft:async()=>({ok:true,value:null}),preview:async()=>({ok:true,value:null}),save:async()=>({ok:true,value:null}),list:async()=>({ok:true,value:[]})}
}
const root=createRoot(document.getElementById('root'))
root.render(React.createElement(App))
window.mountDecisionTest=()=>{
 window.decisionCalls={list:0,detail:0}
 window.failDecisionHistory=true
 window.projectHub={
  ...window.projectHub,
  decisions:{list:async()=>{window.decisionCalls.list++;return {ok:true,value:[{id:'d',project_id:'p',task_id:null,title:'保留决策列表',conclusion:'SQLite',rationale:'本地优先',revision:1,created_at:'2026-11-20',updated_at:'2026-11-20'}]}},detail:async()=>{window.decisionCalls.detail++;if(window.failDecisionHistory)throw new Error('修订历史读取失败');return {ok:true,value:{decision:{id:'d',title:'保留决策列表'},revisions:[{revision:1,title:'保留决策列表',conclusion:'SQLite',rationale:'本地优先',task_id:null,created_at:'2026-11-20'}]}}}}
 }
 root.render(React.createElement(React.StrictMode,null,React.createElement(DecisionsPanel,{projectId:'p',tasks:[],onEdit(){}})))
}
`

test('T7 App inspector: stage modes, queue qualification, history exact target, dirty guard and focus',{timeout:90000},async()=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'需要 PROJECTHUB_PLAYWRIGHT_MODULE')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const route='/__greygreen-inspector',entry='/__greygreen-inspector.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'greygreen-inspector',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==route)return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(route,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))})}}]})
 let browser
 try{
  await server.listen()
  const executablePath=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{channel:'msedge'})})
  const page=await browser.newPage({viewport:{width:1280,height:900}});page.setDefaultTimeout(10000)
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.goto(new URL(route,server.resolvedUrls.local[0]).href)
  const workspaceLayout=()=>page.locator('#content > main > div').first().evaluate(element=>{
   const computed=getComputedStyle(element),rect=element.getBoundingClientRect(),main=element.firstElementChild?.getBoundingClientRect(),inspector=element.children[1]?.getBoundingClientRect()
   return {grid:computed.gridTemplateColumns,gridColumnCount:computed.gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length,rect:{width:rect.width,height:rect.height},main:{width:main?.width??0,height:main?.height??0},inspector:inspector?{width:inspector.width,height:inspector.height}:null,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth}
  })
  await page.getByLabel('切换当前项目').selectOption('a')
  await page.getByRole('button',{name:'阶段与任务'}).click()
  await page.getByText('任务工作台').first().waitFor()
  const breadcrumb=page.getByText('工作空间',{exact:true}).locator('..')
  const crumbText=async()=> (await breadcrumb.innerText()).replace(/\s+/g,'')
  assert.equal(await crumbText(),'工作空间/项目a/阶段与任务')
  let layout=await workspaceLayout()
  assert.equal(layout.gridColumnCount,1)
  assert.equal(layout.inspector,null)
  assert.ok(layout.main.width>=layout.rect.width-1)
  assert.ok(layout.scrollWidth<=layout.clientWidth+1)
  const mode=page.getByRole('group',{name:'任务布局'})
  await mode.getByRole('button',{name:'折叠清单'}).click();assert.equal(await mode.getByRole('button',{name:'阶段板'}).getAttribute('aria-pressed'),'false')
  await mode.getByRole('button',{name:'阶段板'}).click();assert.equal(await mode.getByRole('button',{name:'阶段板'}).getAttribute('aria-pressed'),'true')
  await page.getByRole('button',{name:/人工验收/}).first().click()
  await page.getByRole('alert').filter({hasText:'任务状态已变化'}).count().catch(()=>{})
  await page.getByRole('button',{name:'项目总览'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor()
  await page.evaluate(()=>{window.mock.reset();window.mock.qualification(false)});await page.getByRole('button',{name:/打开任务/}).first().click();await page.getByRole('status').filter({hasText:'任务状态已变化'}).waitFor();assert.equal(await page.locator('[aria-label="任务检验舱"]').count(),0);assert.equal((await page.evaluate(()=>window.mock.calls)).filter(call=>call.startsWith('flow:')).length,0)
  layout=await workspaceLayout();assert.equal(layout.gridColumnCount,1);assert.equal(layout.inspector,null);assert.ok(layout.main.width>=layout.rect.width-1);assert.ok(layout.scrollWidth<=layout.clientWidth+1)
  await page.getByRole('button',{name:'项目总览'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor();await page.evaluate(()=>window.mock.qualification(true));await page.getByRole('button',{name:'刷新队列'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor();await page.getByRole('button',{name:/打开任务/}).first().click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor();await page.getByRole('button',{name:'关闭检验舱'}).waitFor()
  layout=await workspaceLayout();assert.equal(layout.gridColumnCount,2);assert.ok(layout.inspector);assert.ok(layout.main.width<layout.rect.width);assert.ok(layout.scrollWidth<=layout.clientWidth+1);await page.getByRole('button',{name:'关闭检验舱'}).click();layout=await workspaceLayout();assert.equal(layout.gridColumnCount,1);assert.equal(layout.inspector,null);assert.ok(layout.main.width>=layout.rect.width-1)
  await page.getByRole('button',{name:'项目总览'}).click();await page.evaluate(()=>window.mock.qualification(false));await page.getByRole('heading',{name:'任务a'}).waitFor();await page.getByRole('button',{name:'刷新队列'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor();await page.getByRole('button',{name:/打开任务/}).first().click();const needsVerificationInspector=page.getByRole('complementary',{name:'任务检验舱'});await needsVerificationInspector.waitFor();const resultForm=page.getByRole('region',{name:'登记结果'});await resultForm.getByLabel('登记目的',{exact:true}).selectOption('acceptance');await resultForm.getByRole('alert').filter({hasText:'当前后端验收前置条件未满足'}).waitFor();assert.equal(await resultForm.getByRole('button',{name:'保存结果记录'}).isDisabled(),true);assert.equal(await page.evaluate(()=>window.mock.recordCount()),0);await resultForm.getByLabel('登记目的',{exact:true}).selectOption('verification');await page.getByRole('button',{name:'关闭检验舱'}).click()
  await page.evaluate(()=>window.mock.qualification(true));await page.getByRole('button',{name:'项目总览'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor();await page.getByRole('button',{name:'刷新队列'}).click();await page.getByRole('heading',{name:'任务a'}).waitFor();await page.getByRole('button',{name:/打开任务/}).first().click();const readyInspector=page.getByRole('complementary',{name:'任务检验舱'});await readyInspector.waitFor();const readyResultForm=page.getByRole('region',{name:'登记结果'});assert.equal(await readyResultForm.getByRole('alert').filter({hasText:'当前后端验收前置条件未满足'}).count(),0);await readyResultForm.getByLabel('登记目的',{exact:true}).selectOption('acceptance');await readyResultForm.getByLabel('人工验收决定（必选）').selectOption('PASS');await readyResultForm.getByLabel('验收依据或不通过原因（必填）').fill('验证覆盖已恢复');await readyResultForm.getByRole('button',{name:'保存结果记录'}).click();await page.waitForFunction(()=>window.mock.recordCount()===1);assert.equal(await page.evaluate(()=>window.mock.recordCount()),1);await page.getByRole('button',{name:'关闭检验舱'}).click()
  await page.getByRole('button',{name:'项目总览'}).click();await page.getByLabel('切换当前项目').selectOption('c');await page.getByRole('button',{name:'阶段与任务'}).click();await page.getByRole('heading',{name:/组合任务/}).waitFor();await page.getByRole('button',{name:'查看任务详情'}).click();const comboInspector=page.getByRole('complementary',{name:'任务检验舱'});await comboInspector.waitFor();await comboInspector.getByRole('button',{name:'执行与验收'}).click();const comboForm=page.getByRole('region',{name:'登记结果'});await comboForm.getByLabel('登记目的',{exact:true}).selectOption('combined');await comboForm.getByLabel('本人现在作出人工验收决定').check();await comboForm.getByRole('alert').filter({hasText:'当前后端验收前置条件未满足'}).waitFor();assert.equal(await comboForm.getByRole('button',{name:'保存结果记录'}).isDisabled(),true);assert.equal(await page.evaluate(()=>window.mock.recordCount()),1);await comboForm.getByLabel('登记目的',{exact:true}).selectOption('combined');await comboForm.getByLabel('本次登记实际验证').check();await comboForm.getByLabel('执行者或工具（必填）').fill('组合验证执行者');await comboForm.getByLabel('执行结果（必选）').selectOption('SUCCESS');await comboForm.getByLabel('结果摘要（必填）').fill('一次提交三类记录');await comboForm.getByLabel('代码或文档状态（必填）').fill('已实现');await comboForm.getByLabel('验证范围（必填）').fill('全部任务范围');await comboForm.getByLabel('验证结论（必选）').selectOption('PASS');await comboForm.getByLabel('此验证覆盖本次任务的全部验收范围').check();await comboForm.getByLabel('实际观察与验证说明（必填）').fill('已完成全范围验证');await comboForm.getByLabel('人工验收决定（必选）').selectOption('PASS');await comboForm.getByLabel('验收依据或不通过原因（必填）').fill('组合登记依据');await comboForm.getByRole('button',{name:'保存结果记录'}).click();await page.waitForFunction(()=>window.mock.recordCount()===2);const comboPayload=await page.evaluate(()=>window.mock.recordPayload());assert.equal(comboPayload.execution.actor,'组合验证执行者');assert.equal(comboPayload.verification.passed,true);assert.equal(comboPayload.verification.covers_scope,true);assert.equal(comboPayload.acceptance.passed,true)
  await page.getByText('结果与状态已保存；实际记录不等于自动验收。').waitFor()
  await comboInspector.getByRole('button',{name:'调整任务状态'}).click()
  const statusForm=page.getByRole('region',{name:'调整任务状态'})
  assert.equal(await statusForm.getByLabel('新任务状态').inputValue(),'ACCEPTED')
  await statusForm.getByRole('button',{name:'取消编辑（不保存）',exact:true}).click()
  await page.getByRole('button',{name:'项目总览'}).click();await page.getByLabel('切换当前项目').selectOption('a');await page.getByRole('button',{name:'阶段与任务'}).click();await page.getByRole('button',{name:'查看任务详情'}).first().click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor()
  const requirementsTab=page.getByRole('button',{name:'要求与依据'})
  const overview=page.getByRole('button',{name:'项目总览'})
  const close=page.getByRole('button',{name:'关闭检验舱'})
  await requirementsTab.click()
  await page.evaluate(()=>window.mock.holdDraft())
  await page.getByRole('button',{name:'生成最新交接草稿'}).click()
  await overview.and(page.locator(':disabled')).waitFor()
  assert.equal(await close.isDisabled(),true)
  assert.equal(await requirementsTab.isDisabled(),true)
  await page.evaluate(()=>window.mock.releaseDraft())
  await page.getByRole('textbox',{name:'交接正文'}).fill('填写后的交接草稿')
  await close.click();assert.equal(await page.getByRole('alert').filter({hasText:'有未保存的输入'}).count(),1);await page.getByRole('button',{name:'继续编辑'}).click();assert.equal(await page.getByRole('complementary',{name:'任务检验舱'}).count(),1);assert.equal(await page.getByRole('textbox',{name:'交接正文'}).inputValue(),'填写后的交接草稿');await close.click();assert.equal(await page.getByRole('alert').filter({hasText:'有未保存的输入'}).count(),1);await page.getByRole('button',{name:'放弃未保存内容'}).click();assert.equal(await page.getByRole('complementary',{name:'任务检验舱'}).count(),0);assert.equal(await page.evaluate(()=>document.activeElement?.textContent?.trim()),'查看任务详情')
  await page.getByRole('button',{name:'查看任务详情'}).first().click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor();await close.click();assert.equal(await page.getByRole('complementary',{name:'任务检验舱'}).count(),0)
  await page.getByRole('button',{name:'查看任务详情'}).first().click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor();await page.keyboard.press('Escape');assert.equal(await page.getByRole('complementary',{name:'任务检验舱'}).count(),0)
  await page.getByRole('button',{name:'查看任务详情'}).first().click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor();await page.getByRole('button',{name:'要求与依据'}).click();await page.getByRole('button',{name:'生成最新交接草稿'}).click();const snapshotForm=page.getByRole('region',{name:'保存交接快照'});await snapshotForm.getByRole('textbox',{name:'交接正文'}).fill('需要回读确认的交接快照');await page.evaluate(()=>window.mock.holdProjectReads());await snapshotForm.getByRole('button',{name:'保存快照'}).click();await page.waitForFunction(()=>window.mock.projectReadBlocked===true);assert.equal(await snapshotForm.count(),1);assert.equal(await snapshotForm.getByRole('textbox',{name:'交接正文'}).inputValue(),'需要回读确认的交接快照');assert.equal(await snapshotForm.getByRole('button',{name:/保存快照|正在保存/}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'关闭检验舱'}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'要求与依据'}).isDisabled(),true);assert.equal(await page.getByRole('button',{name:'项目总览'}).isDisabled(),true);await page.evaluate(()=>window.mock.releaseProjectReadFailure());await snapshotForm.getByRole('button',{name:'只重读已保存结果'}).waitFor();assert.equal(await snapshotForm.count(),1);assert.equal(await snapshotForm.getByRole('textbox',{name:'交接正文'}).inputValue(),'需要回读确认的交接快照');assert.equal(await snapshotForm.getByRole('button',{name:'已保存',exact:true}).isDisabled(),true);assert.equal(await page.evaluate(()=>window.mock.snapshotSaveCount()),1);await snapshotForm.getByRole('button',{name:'只重读已保存结果'}).click();await page.getByText('快照已保存；可复制或导出。').waitFor();assert.equal(await page.evaluate(()=>window.mock.snapshotSaveCount()),1);assert.equal(await snapshotForm.count(),1)
  await page.getByRole('button',{name:'关闭检验舱'}).click();assert.equal(await page.getByRole('complementary',{name:'任务检验舱'}).count(),0)
  await page.getByRole('button',{name:'执行历史'}).click();await page.getByRole('button',{name:'查看执行详情'}).click();await page.getByRole('complementary',{name:'任务检验舱'}).waitFor();await page.locator('#execution-old-execution').waitFor();assert.equal(await page.locator('[aria-label="任务检验舱"]').count(),1);assert.equal(await page.locator('#execution-old-execution').count(),1)
  assert.equal(await crumbText(),'工作空间/项目a/任务a/执行历史')
  await page.setViewportSize({width:700,height:900});await page.waitForTimeout(50);layout=await workspaceLayout();assert.equal(layout.gridColumnCount,1);assert.ok(layout.inspector);assert.ok(layout.scrollWidth<=layout.clientWidth+1)
  await page.getByRole('button',{name:'关闭检验舱'}).click();assert.equal(await page.locator('[aria-label="任务检验舱"]').count(),0);layout=await workspaceLayout();assert.equal(layout.gridColumnCount,1);assert.equal(layout.inspector,null);assert.ok(layout.scrollWidth<=layout.clientWidth+1);assert.equal(await page.evaluate(()=>document.activeElement?.textContent?.trim()),'查看执行详情')

  await page.getByRole('button',{name:'历史任务',exact:true}).click()
  const retry=page.getByRole('alert').filter({hasText:'历史任务读取失败'}).getByRole('button',{name:'重试查询',exact:true})
  await retry.waitFor()
  await page.evaluate(()=>{window.rejectHistoryTasks=false})
  await retry.click()
  const taskResult=page.getByRole('region',{name:'历史任务查询结果',exact:true})
  const openChain=taskResult.locator('article[data-history-anchor="task-task-a"]').getByRole('button',{name:'查看完整执行链',exact:true})
  await openChain.click()
  const historyInspector=page.getByRole('complementary',{name:'任务检验舱',exact:true})
  await historyInspector.locator('#execution-execution-task-a').waitFor()
  await historyInspector.getByRole('button',{name:'关闭检验舱',exact:true}).click()
  await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='查看完整执行链')
  await page.getByRole('button',{name:'备份与恢复',exact:true}).click()
  await page.getByRole('button',{name:'选择备份并校验'}).click()
  await page.getByText(/外部引用数量：80/).waitFor()
  await page.getByRole('checkbox',{name:/我理解将替换/}).check()
  await page.getByRole('button',{name:'确认恢复管理器数据'}).click()
  await page.getByRole('status').filter({hasText:'恢复成功'}).waitFor()
  const readError=page.getByRole('alert').filter({hasText:'恢复后的项目列表读取失败'})
  await readError.getByRole('button',{name:'重试读取',exact:true}).click()
  await page.locator('select[aria-label="切换当前项目"] option[value="b"]').waitFor({state:'attached'})
  assert.equal(await readError.count(),0)
  assert.equal(await page.getByRole('status').filter({hasText:'恢复成功'}).count(),1)
  assert.equal(await page.locator('select[aria-label="切换当前项目"] option[value="a"]').count(),0)
  assert.equal(await crumbText(),'工作空间/设置与数据/备份与恢复')
  assert.deepEqual(errors,[])
  await page.evaluate(()=>window.mountDecisionTest())
  await page.getByRole('button',{name:'查看修订历史'}).click()
  await page.getByRole('alert').filter({hasText:'修订历史读取失败'}).waitFor()
  assert.equal(await page.getByRole('heading',{name:'保留决策列表'}).count(),1)
  const before=await page.evaluate(()=>window.decisionCalls.list)
  await page.evaluate(()=>{window.failDecisionHistory=false})
  await page.getByRole('button',{name:'重试修订历史'}).click()
  await page.getByRole('region',{name:'决策修订历史'}).waitFor()
  assert.equal((await page.evaluate(()=>window.decisionCalls.list)),before)
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
