import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

export async function m1Scenario({api,unwrap,execute,until,clickText,selectValue,capture,resize,report}) {
  const call = async (namespace, method, input) => unwrap(await api(namespace, method, input))
  const save = (method, input) => call('projects', method, {request_id:randomUUID(), ...input})
  const detail = project_id => call('projects', 'detail', {project_id})
  const create = async (name, priority) => (await save('saveProject', {data:{name, priority, goal:'核对项目当前任务状态'}})).id
  const phase = async (project_id, name) => (await save('savePhase', {project_id, data:{name}})).id
  const task = async (project_id, phase_id, title) => (await save('saveTask', {project_id, data:{phase_id, title}})).id
  const line = async (project_id, phase_id, task_id=null) => save('setMainline', {project_id, phase_id, task_id, expected_revision:(await detail(project_id)).project.revision, reason:'M1 隔离验证'})
  const transition = async (project_id, task_id, status, input={}) => {
    const {task} = await call('flow', 'detail', {project_id,task_id})
    return save('transitionTask', {project_id,task_id,status,expected_revision:task.revision,...input})
  }
  const evidence = async (project_id, task_id, covers_scope, accepted=false) => {
    await transition(project_id,task_id,'IN_PROGRESS')
    const {task} = await call('flow','detail',{project_id,task_id})
    await call('flow','record',{
      project_id,task_id,expected_revision:task.revision,request_id:randomUUID(),
      execution:{actor:'M1 隔离验证',outcome:'SUCCESS',summary:'执行测试任务',state:'m1-test'},
      verification:{method:'TEST',scope:'测试任务要求',state:'m1-test',passed:true,covers_scope,notes:'进度统计夹具'},
      ...(accepted?{acceptance:{passed:true,notes:'隔离库测试数据'}}:{}),
    })
  }
  const overview = '[aria-label="项目列表"]'
  const summary = '[aria-label="任务状态统计"]'
  const projectNav = 'nav[aria-label="项目导航"] button'
  const row = name => `article[aria-label="项目：${name}"]`
  const text = selector => execute('return document.querySelector(arguments[0])?.innerText ?? ""',[selector])
  async function waitText(selector, value) {
    await until(async()=>{assert.ok((await text(selector)).includes(value),`${selector} should contain ${value}`);return true})
  }
  const refreshHome = () => clickText('button','刷新项目')
  const goHome = async () => {
    await clickText('nav[aria-label="主导航"] button','项目总览')
    await waitText(overview,'全部项目')
  }
  const shownTasks = () => execute('return Array.from(document.querySelectorAll("[aria-label=项目任务] article[id]"),el=>el.id.slice(5))')
  const currentFilter = () => execute('return document.querySelector("select[aria-label=筛选任务状态]")?.value')
  await execute('window.m1Errors=[];window.addEventListener("error",e=>window.m1Errors.push(e.message));window.addEventListener("unhandledrejection",e=>window.m1Errors.push(String(e.reason)))')
  await waitText(overview,'还没有项目')
  assert.deepEqual(await call('projects','list'),[])

  const mixed = await create('混合状态',0)
  const current = await phase(mixed,'当前阶段样例')
  await phase(mixed,'尚无任务阶段')
  const blocked = await task(mixed,current,'阻塞任务样例')
  const accepted = await task(mixed,current,'已验收后重开')
  const ready = await task(mixed,current,'可人工验收')
  const partial = await task(mixed,null,'未分配且需补验证')
  const deferred = await task(mixed,current,'本阶段已延期')
  await transition(mixed,blocked,'IN_PROGRESS')
  await transition(mixed,blocked,'BLOCKED',{reason:'等待测试设备'})
  await transition(mixed,deferred,'DEFERRED',{reason:'夹具延期'})
  await line(mixed,current,blocked)
  await evidence(mixed,accepted,true,true)
  await evidence(mixed,ready,true)
  await evidence(mixed,partial,false)
  await call('requirements','save',{project_id:mixed,request_id:randomUUID(),data:{title:'待处理需求样例'}})

  const direct = await create('直接管理任务',1)
  await task(direct,null,'未分配任务')
  const excluded = await create('仅延期取消',2)
  const excludedPhase = await phase(excluded,'存档阶段')
  await line(excluded,excludedPhase)
  await transition(excluded,await task(excluded,excludedPhase,'延期'),'DEFERRED',{reason:'夹具延期'})
  await transition(excluded,await task(excluded,excludedPhase,'取消'),'CANCELLED',{reason:'夹具取消'})
  await save('setProjectStatus',{project_id:excluded,status:'PAUSED',expected_revision:(await detail(excluded)).project.revision})

  await refreshHome()
  await waitText(row('混合状态'),'1 项待人工验收')
  await waitText(overview,'数据读取于')
  const mixedText = await text(row('混合状态'))
  for(const value of ['核对项目当前任务状态','2 个阶段','当前阶段样例','阻塞任务样例','总任务 5','常规推进 4','已实现 1','已验证 1','已验收 1','已延期 1','1 项阻塞','1 项待处理需求']) {
    assert.ok(mixedText.includes(value),mixedText)
  }
  await waitText(row('直接管理任务'),'0 个阶段')
  await waitText(row('仅延期取消'),'常规推进 0')
  await selectValue('项目状态','PAUSED')
  assert.equal(await execute('return document.querySelectorAll("[aria-label=项目列表] article").length'),1)
  await selectValue('项目状态','ALL')
  await selectValue('项目优先级','0')
  assert.equal(await execute('return document.querySelectorAll("[aria-label=项目列表] article").length'),1)
  await selectValue('项目优先级','ALL')
  await selectValue('排序','priority')
  assert.equal(await execute('return document.querySelector("[aria-label=项目列表] article").getAttribute("aria-label")'),'项目：混合状态')
  report.checks.push('首页展示全部项目的目标、阶段及状态和真实提醒，状态、优先级和排序可用')

  await capture('m1-overview')
  await resize(760,900)
  await until(()=>execute('return window.innerWidth<=760'))
  assert.equal(await execute('return document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'),true)
  await capture('m1-narrow')
  await resize(1280,900)

  await clickText(`${row('混合状态')} button`,'1 项待人工验收')
  await until(async()=>await currentFilter()==='READY')
  assert.deepEqual(await shownTasks(),[ready])
  await clickText(projectNav,'概览')
  await waitText(summary,'已取消 0')
  await waitText('[aria-label="当前主线"]','已验收 1 / 常规推进 3')
  await capture('m1-project')
  await clickText('[aria-label="待处理摘要"] button','1\n需补验证')
  await until(async()=>await currentFilter()==='NEEDS_VERIFICATION')
  assert.deepEqual(await shownTasks(),[partial])
  await waitText('[aria-label="项目阶段"]','尚无任务')
  await goHome()
  await clickText(`${row('混合状态')} button`,'1 项阻塞')
  await until(async()=>await currentFilter()==='BLOCKED')
  assert.deepEqual(await shownTasks(),[blocked])
  report.checks.push('桌面入口按后端验收资格区分待人工验收和需补验证，阻塞入口定位到正确项目的任务筛选')

  await transition(mixed,accepted,'IN_PROGRESS',{reopen_confirmed:true,reopen_reason:'验证重开后的当前状态'})
  await clickText(projectNav,'概览')
  await clickText('button[aria-label="刷新"]','')
  await waitText(summary,'已验收 0')
  await waitText('[aria-label="当前主线"]','已验收 0 / 常规推进 3')
  assert.equal((await detail(mixed)).project.current_phase_id,current)
  await goHome()
  await clickText(`${row('直接管理任务')} button`,'直接管理任务')
  await waitText(summary,'总任务 1')
  await waitText('[aria-label="当前主线"]','未设置当前阶段')
  assert.equal(await execute('return !!document.querySelector("[aria-label=阶段验收统计]")'),false)
  await goHome()
  await clickText(`${row('仅延期取消')} button`,'仅延期取消')
  await waitText('[aria-label="阶段验收统计"]','无常规推进任务')
  await waitText('[aria-label="阶段验收统计"]','延期 1 · 取消 1')
  report.checks.push('空阶段、无阶段和仅延期取消分别显示，重开后全量统计按当前状态刷新')

  await goHome()
  // 延迟并拒绝一次列表读取，成功读取仍全部走真实 IPC。
  await execute('window.m1OriginalList=window.projectHub.projects.list;window.projectHub.projects.list=()=>new Promise(resolve=>{window.m1FailRead=()=>resolve({ok:false,error:{code:"STORAGE_ERROR",message:"M1 读取故障注入"}})})')
  await refreshHome()
  await waitText('main [role="status"]','正在读取本地项目数据…')
  assert.equal(await execute('return !!document.querySelector("[aria-label=项目列表]")'),false)
  await execute('window.m1FailRead()')
  await waitText('[role="alert"]','M1 读取故障注入')
  assert.equal(await execute('return !!document.querySelector("[aria-label=项目列表]")'),false)
  await execute('window.projectHub.projects.list=window.m1OriginalList;delete window.m1OriginalList;delete window.m1FailRead')
  await clickText('button','重试读取')
  await waitText(row('混合状态'),'总任务 5')
  assert.equal(await execute('return document.querySelector("select[aria-label=排序]").value'),'priority')
  assert.deepEqual(await execute('return window.m1Errors'),[])
  report.checks.push('读取故障显示错误和重试入口，重试后恢复真实统计及既有排序，窄窗无横向溢出')
  report.uiEvidence=['m1-overview.png','m1-project.png','m1-narrow.png']
}
