import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

// 仅使用本轮隔离库，成功读写均走真实 IPC；错误分支单独注入并恢复。
export async function m3Scenario({api,unwrap,execute,until,clickText,selectValue,fillLabel,resize,capture,report}){
 const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
 const save=(method,input)=>call('projects',method,{request_id:randomUUID(),...input})
 const p=(await save('saveProject',{data:{name:'M3 摘要项目'}})).id
 const direct=(await save('saveProject',{data:{name:'M3 无阶段'}})).id
 const empty=(await save('saveProject',{data:{name:'M3 未填写'}})).id
 const detail=()=>call('projects','detail',{project_id:p})
 const phase=(await save('savePhase',{project_id:p,data:{name:'当前阶段',goal:'摘要验证'}})).id
 const focus=(await save('saveTask',{project_id:p,data:{title:'关注任务',phase_id:phase}})).id
 await save('setMainline',{project_id:p,phase_id:phase,task_id:focus,expected_revision:(await detail()).project.revision,reason:'隔离主线'})
 const next='等待人工确认范围；不等同关注任务。\n'+'长下一步内容。'.repeat(90)+'下一步末尾'
 await call('memory','save',{project_id:p,request_id:randomUUID(),data:{next_step:next}})
 await call('memory','save',{project_id:direct,request_id:randomUUID(),data:{next_step:'无阶段也可以等待验收'}})
 const blockers=[],issues=[]
 for(let i=0;i<4;i++){
  const task=(await save('saveTask',{project_id:p,data:{title:`阻塞任务 ${i}`,phase_id:i%2?null:phase}})).id
  await save('transitionTask',{project_id:p,task_id:task,expected_revision:1,status:'IN_PROGRESS'})
  await save('transitionTask',{project_id:p,task_id:task,expected_revision:2,status:'BLOCKED',reason:`真实阻塞原因 ${i} `+'详细依据。'.repeat(80)})
  blockers.push(task)
  issues.push((await call('memory','saveIssue',{project_id:p,request_id:randomUUID(),data:{title:`未解决问题 ${i}`,details:`问题原文 ${i} `+'详细问题。'.repeat(80)}})).id)
 }
 await call('memory','saveIssue',{project_id:p,request_id:randomUUID(),data:{title:'已解决问题',resolved:true}})
 const before=await detail(),memoryBefore=await call('memory','detail',{project_id:p})
 const nav='nav[aria-label="项目导航"] button',row=name=>`article[aria-label="项目：${name}"]`
 const text=selector=>execute('return document.querySelector(arguments[0])?.innerText??""',[selector])
 const waitText=(selector,value)=>until(async()=>{assert.ok((await text(selector)).includes(value),`${selector} lacks ${value}`);return true})
 async function home(){await clickText('nav[aria-label="主导航"] button','项目总览');await waitText(row('M3 摘要项目'),'下一步行动')}
 async function project(){await home();await clickText(row('M3 摘要项目')+' button','M3 摘要项目');await waitText('[aria-label="下一步行动"]','等待人工确认范围')}
 await execute('window.m3Errors=[];window.addEventListener("error",e=>window.m3Errors.push(e.message));window.addEventListener("unhandledrejection",e=>window.m3Errors.push(String(e.reason)))')
 await home()
 await waitText(row('M3 无阶段'),'无阶段也可以等待验收');await waitText(row('M3 未填写'),'尚未记录下一步行动')
 const summary=before.action_summary
 await waitText(row('M3 摘要项目'),'真实阻塞原因')
 assert.equal(await execute('return document.querySelectorAll(arguments[0]).length',[row('M3 摘要项目')+' [aria-label=下一步行动]']),1)
 await clickText(row('M3 摘要项目')+' button','展开完整下一步');await waitText(row('M3 摘要项目'),'下一步末尾')
 assert.equal(await execute('return document.querySelector(arguments[0]).getAttribute("datetime")',[row('M3 摘要项目')+' time']),memoryBefore.memory.updated_at)
 await clickText(row('M3 摘要项目')+' button','收起下一步')
 await execute('window.scrollTo(0,0)')
 await capture('m3-home')
 const first=summary.blocked_tasks[0]
 await clickText(row('M3 摘要项目')+' button',first.title+' · 查看阻塞依据')
 await until(()=>execute('return document.activeElement?.id===arguments[0]',['task-'+first.id]))
 await waitText('#task-'+first.id,'真实阻塞原因')
 await clickText('#task-'+first.id+' button','查看任务详情');await waitText('[aria-label="任务要求"]','详细依据')
 await clickText('button','返回列表')
 report.checks.push('首页显示真实下一步和记忆更新时间，无阶段与缺失记录如实显示，长下一步可展开；阻塞依据定位原任务和原文')

 await clickText(nav,'概览');await waitText('[aria-label="阻塞与问题摘要"]','查看全部阻塞任务（4）')
 await waitText('[aria-label="阻塞与问题摘要"]','查看全部问题（4 项未解决）')
 assert.equal(await execute('return document.querySelectorAll("[aria-label=阻塞与问题摘要] article").length'),6)
 const issue=summary.open_issues[0]
 await clickText('[aria-label="阻塞与问题摘要"] button',issue.title)
 await until(()=>execute('return document.activeElement?.id===arguments[0]',['issue-'+issue.id]))
 await waitText('#issue-'+issue.id,'详细问题')
 await clickText(nav,'概览');await clickText('[aria-label="阻塞与问题摘要"] button','查看全部问题（4 项未解决）')
 await waitText('[aria-label="项目问题"]','问题 · 4 项未解决')
 assert.equal(await execute('return document.querySelectorAll("[aria-label=项目问题] article").length'),5)
 await clickText(nav,'概览');await clickText('[aria-label="阻塞与问题摘要"] button','查看全部阻塞任务（4）')
 assert.equal(await execute('return document.querySelectorAll("[aria-label=项目任务] article[id]").length'),4)
 await clickText(nav,'概览')
 await execute('document.querySelector("[aria-label=阻塞与问题摘要]").scrollIntoView({block:"start"})')
 await capture('m3-project')
 assert.deepEqual(await call('memory','detail',{project_id:p}),memoryBefore)
 assert.deepEqual((await detail()).project,before.project)
 report.checks.push('项目概览显示阻塞与未解决问题摘要，超过三条有全部入口；问题直达原记录，读取和定位不创建或修改业务数据')

 await save('setMainline',{project_id:p,phase_id:phase,task_id:null,expected_revision:(await detail()).project.revision,reason:'改变关注但不改下一步'})
 await clickText('button[aria-label="刷新"]','')
 await waitText('[aria-label="当前主线"]','关注任务：未设置')
 assert.equal((await detail()).action_summary.memory.next_step,next)
 await clickText('[aria-label="下一步行动"] button','查看原项目记忆')
 await waitText('[aria-label="项目记忆资料"]','等待人工确认范围')
 await clickText('button','编辑项目记忆');await fillLabel('下一步','更新后下一步')
 await clickText('button','保存项目记忆');await waitText('[aria-label="项目记忆资料"]','更新后下一步')
 await clickText(nav,'概览');await waitText('[aria-label="下一步行动"]','更新后下一步')
 await home();await waitText(row('M3 摘要项目'),'更新后下一步')
 report.checks.push('关注变化不重写文字下一步；既有记忆表单保存后首页和概览读取最新原记录')

 await execute('window.m3List=window.projectHub.projects.list;window.projectHub.projects.list=()=>Promise.resolve({ok:false,error:{code:"STORAGE_ERROR",message:"M3 摘要读取失败"}})')
 await clickText('button','刷新项目');await waitText('[role="alert"]','M3 摘要读取失败')
 assert.equal(await execute('return !!document.querySelector("[aria-label=下一步行动]")'),false)
 await execute('window.projectHub.projects.list=window.m3List;delete window.m3List')
 await clickText('button','重试读取');await waitText(row('M3 摘要项目'),'更新后下一步')
 await resize(760,900)
 assert.equal(await execute('return document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'),true)
 await capture('m3-narrow');await resize(1280,900)
 assert.deepEqual(await execute('return window.m3Errors'),[])
 report.checks.push('摘要读取失败不伪装未填写，重试恢复真实数据；窄窗无横向溢出与运行时异常')
 report.uiEvidence=['m3-home.png','m3-project.png','m3-narrow.png']
}
