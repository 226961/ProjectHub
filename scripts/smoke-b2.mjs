import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

export async function b2Scenario({execute,request,api,unwrap,until,clickText,selectValue,fillLabel,element,delay,closeSession,launch,directory,report,getSession}) {
  await execute('window.__b2Errors=[];window.addEventListener("error",e=>window.__b2Errors.push(e.message));window.addEventListener("unhandledrejection",e=>window.__b2Errors.push(String(e.reason)))')
  // All fixtures are created by real Rust IPC in the unique --profile=test database.
  const fixture=await request('POST','/session/'+getSession()+'/execute/async',{
    script: `const done=arguments[arguments.length-1];(async()=>{
      const call=async(ns,m,input)=>{const r=await window.projectHub[ns][m](input);if(!r.ok)throw new Error(JSON.stringify(r));return r.value};
      const id=()=>crypto.randomUUID();const p1=(await call('projects','saveProject',{request_id:id(),data:{name:'B2 分页与旧记录'}})).id;
      const phase=(await call('projects','savePhase',{request_id:id(),project_id:p1,data:{name:'B2 隔离阶段'}})).id;
      const t1=(await call('projects','saveTask',{request_id:id(),project_id:p1,data:{title:'B2 历史任务',phase_id:phase}})).id;
      const key={project_id:p1,task_id:t1};const flow=()=>call('flow','detail',key);
      const record=async(extra)=>call('flow','record',{...key,request_id:id(),expected_revision:(await flow()).task.revision,...extra});
      await call('projects','setMainline',{request_id:id(),project_id:p1,expected_revision:(await call('projects','detail',{project_id:p1})).project.revision,phase_id:phase,task_id:t1,reason:'隔离主线'});
      await call('projects','transitionTask',{...key,request_id:id(),expected_revision:(await flow()).task.revision,status:'IN_PROGRESS'});
      const oldSnap=(await call('flow','saveSnapshot',{...key,request_id:id(),expected_revision:(await flow()).task.revision,body:'B2 指定旧快照正文'})).id;
      const proof={method:'MANUAL',scope:'全部范围',state:'b2-v1',passed:true,covers_scope:true,notes:'B2 仅测试验证依据'};
      const old=(await record({execution:{actor:'B2隔离测试',outcome:'SUCCESS',summary:'B2 旧执行摘要',state:'b2-v1',snapshot_id:oldSnap},verification:proof})).id;
      await call('projects','transitionTask',{...key,request_id:id(),expected_revision:(await flow()).task.revision,status:'IN_PROGRESS'});
      const newSnap=(await call('flow','saveSnapshot',{...key,request_id:id(),expected_revision:(await flow()).task.revision,body:'B2 最新快照正文'})).id;
      const current=(await record({execution:{actor:'B2隔离测试',outcome:'SUCCESS',summary:'B2 新执行摘要',state:'b2-v1',snapshot_id:newSnap},verification:proof})).id;
      for(let i=0;i<53;i++)await record({execution:{actor:'B2隔离测试',outcome:i%2?'FAILED':'INTERRUPTED',summary:'B2 分页填充 '+i,state:'b2-v1'}});
      const implemented=(await call('projects','saveTask',{request_id:id(),project_id:p1,data:{title:'B2 仅实现'}})).id;
      await call('projects','transitionTask',{project_id:p1,task_id:implemented,request_id:id(),expected_revision:1,status:'IN_PROGRESS'});
      await call('flow','record',{project_id:p1,task_id:implemented,request_id:id(),expected_revision:2,execution:{actor:'B2隔离测试',outcome:'SUCCESS',summary:'B2 仅实现未验证',state:'b2-v1'}});
      await call('projects','setProjectStatus',{project_id:p1,request_id:id(),expected_revision:(await call('projects','detail',{project_id:p1})).project.revision,status:'ARCHIVED'});
      const p2=(await call('projects','saveProject',{request_id:id(),data:{name:'B2 跨项目'}})).id;
      const t2=(await call('projects','saveTask',{request_id:id(),project_id:p2,data:{title:'B2 跨项目待验收'}})).id;
      await call('projects','transitionTask',{project_id:p2,task_id:t2,request_id:id(),expected_revision:1,status:'IN_PROGRESS'});
      const other=(await call('flow','record',{project_id:p2,task_id:t2,request_id:id(),expected_revision:2,execution:{actor:'B2隔离测试',outcome:'SUCCESS',summary:'B2 跨项目执行',state:'b2-v1'},verification:proof})).id;
      return {p1,t1,p2,t2,old,current,other};
    })().then(done,error=>done({error:String(error)}));`,args:[]},120000)
  assert.ok(!fixture.error,JSON.stringify(fixture));report.b2=fixture
  const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
  const before1=await call('projects','detail',{project_id:fixture.p1}),before2=await call('projects','detail',{project_id:fixture.p2})
  const pending=await call('history','pendingAcceptance',{}),all=await call('history','executions',{})
  assert.equal(all.total,57);assert.equal(all.items.length,50);assert.equal(pending.total,2)
  const projects=await call('projects','list');assert.equal(projects.reduce((sum,p)=>sum+p.pending_acceptance_count,0),pending.total)
  report.checks.push('B2: real SQLite pagination retains archived projects, old rounds, failed/interrupted records; pending agrees with overview')
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return !document.querySelector("nav[aria-label=主导航] button").disabled'))
  await clickText('nav[aria-label="主导航"] button','执行历史')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("57 条执行记录")'))
  assert.equal(await execute('return !!document.querySelector("nav[aria-label=项目导航]")'),false)
  await selectValue('筛选历史项目',fixture.p1)
  await until(()=>execute('return !!document.querySelector(arguments[0])',['select[aria-label="筛选历史任务"] option[value="'+fixture.t1+'"]']))
  await selectValue('筛选历史任务',fixture.t1);await fillLabel('关键词','B2')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("55 条执行记录")'))
  await clickText('button','下一页')
  await until(()=>execute('return document.querySelector("[aria-label=历史分页]")?.textContent.includes("第 2 页") && document.querySelectorAll("[aria-label=执行查询结果] article").length===5'))
  const target='article[data-execution-id="'+fixture.old+'"] button'
  await execute('document.querySelector(arguments[0]).scrollIntoView({block:"center"})',[target]);await delay(100)
  const savedScroll=await execute('return window.scrollY')
  report.b2.scroll={expected:savedScroll}
  await execute('document.querySelector(arguments[0]).addEventListener("click",()=>{window.__b2ClickScroll=window.scrollY},{once:true})',[target])
  await request('POST','/session/'+getSession()+'/element/'+await element(target)+'/click',{})
  await until(()=>execute('return document.getElementById(arguments[0])?.open',['execution-'+fixture.old]))
  report.b2.scroll.atClick=await execute('return window.__b2ClickScroll')
  assert.equal(await execute('return document.getElementById(arguments[0]).innerText.includes("B2 指定旧快照正文")',['execution-'+fixture.old]),true)
  assert.equal(await execute('return document.getElementById(arguments[0]).innerText.includes("B2 最新快照正文")',['execution-'+fixture.old]),false)
  assert.equal(await execute('return document.getElementById(arguments[0]).open',['execution-'+fixture.current]),false)
  assert.equal(await execute('return Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("保存结果")||b.textContent.includes("生成最新交接草稿"))'),false)
  await writeFile(join(directory,'b2-target-old.png'),Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
  await clickText('button','返回列表')
  await until(()=>execute('return document.querySelectorAll("[aria-label=执行查询结果] article").length===5'))
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选历史项目]").value'),fixture.p1)
  assert.equal(await execute('return document.querySelector("select[aria-label=筛选历史任务]").value'),fixture.t1)
  assert.equal(await execute('return document.querySelector("input[aria-label=历史关键词]").value'),'B2')
  await delay(250)
  report.b2.scroll.restored=await execute('return window.scrollY')
  await until(()=>execute('return Math.abs(window.scrollY-arguments[0])<12',[savedScroll]))
  assert.equal(await execute('return document.querySelector("[aria-label=历史分页]").textContent.includes("第 2 页")'),true)
  report.checks.push('B2: exact old execution and linked snapshot opened read-only; filters, page 2 and scroll restored on return')
  await fillLabel('关键词','不存在')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("共 0 条")'))
  assert.equal(await execute('return document.querySelector("[aria-label=历史分页]").textContent.includes("第 1 页")'),true)
  await clickText('button','清空筛选')
  await clickText('nav[aria-label="历史查询导航"] button','待验收')
  await until(()=>execute('return document.querySelector("[aria-label=待验收查询结果]")?.textContent.includes("2 项待验收任务")'))
  const other='article[data-execution-id="'+fixture.other+'"] button'
  await request('POST','/session/'+getSession()+'/element/'+await element(other)+'/click',{})
  await until(()=>execute('return document.getElementById(arguments[0])?.open',['execution-'+fixture.other]))
  assert.equal(await execute('return document.querySelector("h1").textContent'),'任务详情：B2 跨项目待验收')
  assert.equal(await execute('return document.getElementById(arguments[0]).innerText.includes("未关联交接快照")',['execution-'+fixture.other]),true)
  await clickText('button','返回列表')
  await until(()=>execute('return document.querySelector("[aria-label=待验收查询结果]")?.textContent.includes("2 项待验收任务")'))
  // Delay genuine IPC responses to prove that stale reads cannot overwrite new filters.
  await clickText('nav[aria-label="历史查询导航"] button','执行历史')
  await execute('window.__b2Original=window.projectHub.history.executions;window.projectHub.history.executions=async q=>{const result=await window.__b2Original(q);if(q.keyword==="迟到")await new Promise(ok=>setTimeout(ok,1200));return result}')
  await fillLabel('关键词','迟到');await fillLabel('关键词','B2')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("57 条执行记录")'))
  await delay(1400)
  assert.equal(await execute('return document.querySelector("[aria-label=执行查询结果]").textContent.includes("57 条执行记录")'),true)
  await execute('window.projectHub.history.executions=window.__b2Original;delete window.__b2Original')
  // One transient fault is injected at the UI boundary, then the real read is restored.
  await execute('window.__b2Original=window.projectHub.history.executions;window.projectHub.history.executions=async()=>({ok:false,error:{code:"STORAGE_ERROR",message:"B2 注入瞬时读取失败"}})')
  await fillLabel('关键词','重试')
  await until(()=>execute('return document.querySelector("[role=alert]")?.textContent.includes("B2 注入瞬时读取失败")'))
  await execute('window.projectHub.history.executions=window.__b2Original;delete window.__b2Original')
  await clickText('button','重试查询')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("共 0 条")'))
  assert.equal(await execute('return document.querySelector("input[aria-label=历史关键词]").value'),'重试')
  await clickText('button','清空筛选')
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("57 条执行记录")'))
  await writeFile(join(directory,'b2-global.png'),Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
  assert.deepEqual(await call('projects','detail',{project_id:fixture.p1}),before1)
  assert.deepEqual(await call('projects','detail',{project_id:fixture.p2}),before2)
  assert.deepEqual(await execute('return window.__b2Errors'),[])
  report.checks.push('B2: empty/filter-reset, real delayed response, fault-injected retry and cross-project navigation pass without business data changes')
  await closeSession();await launch()
  assert.equal((await call('history','executions',{})).total,57);assert.equal((await call('history','pendingAcceptance',{})).total,2)
  report.checks.push('B2: same isolated v5 database remains queryable after restart')
}
