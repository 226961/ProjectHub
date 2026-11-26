import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

export async function b3Scenario({execute,request,api,unwrap,until,clickText,selectValue,closeSession,launch,checkClipboard,directory,report,getSession}) {
  await execute('window.__b3Errors=[];window.addEventListener("error",e=>window.__b3Errors.push(e.message));window.addEventListener("unhandledrejection",e=>window.__b3Errors.push(String(e.reason)))')
  const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
  const project_id=(await call('projects','saveProject',{request_id:randomUUID(),data:{name:'B3 证据复核隔离项目'}})).id
  const task_id=(await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'B3 按执行复核证据'}})).id
  const key={project_id,task_id},flow=()=>call('flow','detail',key)
  const record=async extra=>call('flow','record',{...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,...extra})
  await call('projects','transitionTask',{...key,request_id:randomUUID(),expected_revision:1,status:'IN_PROGRESS'})
  const snapshot_id=(await call('flow','saveSnapshot',{...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,body:'B3 旧执行的交接正文'})).id
  const old=(await record({execution:{actor:'B3 隔离检查',outcome:'SUCCESS',summary:'旧轮次已实现',state:'b3-v1',snapshot_id}})).id
  const proof={method:'TEST',scope:'B3 全部验收范围',command:'npm test -- evidence',state:'b3-v1',passed:false,covers_scope:true,notes:'B3 初次验证失败'}
  await record({execution_id:old,verification:proof})
  const failed=(await flow()).verifications[0].id
  const references='C:\\证据目录\\报告.txt\r\nhttps://example.test/只展示不打开\n<script>window.__b3Executed=true</script>\n  原始缩进与中文🙂'
  await record({execution_id:old,verification:{...proof,passed:true,notes:'B3 复核通过依据',references,resolves:[failed]},acceptance:{passed:false,notes:'B3 历史人工验收不通过（合成测试记录）'}})
  const fixed=(await flow()).verifications[0].id
  const current=(await record({execution:{actor:'B3 隔离检查',outcome:'SUCCESS',summary:'当前轮次已实现',state:'b3-v2'},verification:{method:'MANUAL',scope:'B3 当前人工检查范围',state:'b3-v2',passed:true,covers_scope:true,notes:'B3 当前已验证，尚未验收'}})).id
  await call('projects','setProjectStatus',{project_id,request_id:randomUUID(),expected_revision:(await call('projects','detail',{project_id})).project.revision,status:'ARCHIVED'})
  const before=await flow(),projectBefore=await call('projects','detail',{project_id})
  assert.equal(before.task.status,'VERIFIED')
  assert.equal(before.verifications.find(v=>v.id===fixed).references,references)
  const copyKey={...key,execution_id:old,verification_id:fixed}
  for(const bad of [{...copyKey,execution_id:current},{...copyKey,task_id:randomUUID()},{...copyKey,text:'arbitrary clipboard text'}]){
    assert.equal((await api('flow','copyReferences',bad)).ok,false)
  }
  assert.equal((await api('flow','copyReferences',{...key,execution_id:current,verification_id:before.verifications.find(v=>v.execution_id===current).id})).ok,false)
  report.checks.push('B3: native IPC rejects cross-execution/task, arbitrary text and empty references; archived old evidence remains available')
  // Fixtures use IPC directly; refresh the shell's project options before filtering.
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return !document.querySelector("nav[aria-label=主导航] button").disabled'))
  await clickText('nav[aria-label="主导航"] button','执行历史')
  await until(()=>execute('return !!document.querySelector(arguments[0])',['select[aria-label="筛选历史项目"] option[value="'+project_id+'"]']))
  await selectValue('筛选历史项目',project_id)
  await until(()=>execute('return document.querySelector("[aria-label=执行查询结果]")?.textContent.includes("2 条执行记录")'))
  await clickText('article[data-execution-id="'+old+'"] button','查看执行详情')
  const oldSelector='#execution-'+old,fixedSelector='#verification-'+fixed,failedSelector='#verification-'+failed
  await until(()=>execute('return document.querySelector(arguments[0])?.open',[oldSelector]))
  const oldText=await execute('return document.querySelector(arguments[0]).innerText',[oldSelector])
  for(const text of ['旧轮次','B3 旧执行的交接正文','测试','B3 全部验收范围','npm test -- evidence','b3-v1','B3 复核通过依据','解决此失败','已解决的失败','人工验收不通过'])assert.ok(oldText.includes(text),text)
  assert.equal(await execute('return document.querySelector("[aria-label=任务历史]").innerText.includes("当前任务状态：已验证")'),true)
  assert.equal(await execute('return document.querySelector(arguments[0]+" pre").textContent',[fixedSelector+' [class*=evidenceReferences]']),references)
  assert.equal(await execute('return !!window.__b3Executed || !!document.querySelector("[aria-label=任务历史] a[href^=https]")'),false)
  assert.equal(await execute('return document.querySelector(arguments[0]+" [data-acceptance-id] a").getAttribute("href")',[oldSelector]),fixedSelector)
  const readable=await execute('return document.querySelector(arguments[0]+" [data-acceptance-id] a").textContent',[oldSelector])
  assert.ok(readable.includes(proof.scope));assert.ok(readable.includes('通过'))
  await clickText(oldSelector+' [data-acceptance-id] a',readable)
  assert.equal(await execute('return document.activeElement.id'),'verification-'+fixed)
  const failedLink=await execute('return document.querySelector(arguments[0]+" a").textContent',[fixedSelector])
  await clickText(fixedSelector+' a',failedLink)
  assert.equal(await execute('return document.activeElement.id'),'verification-'+failed)
  report.checks.push('B3: exact old execution, complete verification fields, readable acceptance and bidirectional resolution links focus the right evidence')
  // Fault injection is limited to the UI transport boundary; retry uses genuine Rust/native clipboard.
  await execute('window.__b3Copy=window.projectHub.flow.copyReferences;window.projectHub.flow.copyReferences=async()=>({ok:false,error:{code:"STORAGE_ERROR",message:"B3 注入临时剪贴板错误"}})')
  await clickText(fixedSelector+' button','复制已保存引用')
  await until(()=>execute('return document.querySelector(arguments[0]+" [role=alert]")?.textContent.includes("已保存记录不受影响")',[fixedSelector]))
  assert.deepEqual(await flow(),before)
  await execute('window.projectHub.flow.copyReferences=window.__b3Copy;delete window.__b3Copy')
  const expectedFile=join(directory,'b3-reference.txt');await writeFile(expectedFile,references)
  await checkClipboard(copyKey,expectedFile,()=>clickText(fixedSelector+' button','重试复制引用'))
  await until(()=>execute('return document.querySelector(arguments[0]+" [role=status]")?.textContent.includes("已复制保存的引用原文")',[fixedSelector]))
  assert.deepEqual(await flow(),before)
  report.checks.push('B3: injected copy failure leaves records intact; UI retry copies exact saved text via native clipboard and restores original clipboard')
  await execute('document.querySelector(arguments[0]).scrollIntoView({block:"start"})',[fixedSelector])
  await writeFile(join(directory,'b3-evidence.png'),Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
  await request('POST','/session/'+getSession()+'/window/rect',{width:760,height:720})
  await execute('document.body.style.zoom="1.25"')
  assert.equal(await execute('return document.documentElement.scrollWidth<=window.innerWidth+2'),true)
  await writeFile(join(directory,'b3-narrow.png'),Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
  await execute('document.body.style.zoom="1";document.querySelector(arguments[0]).open=true',['#execution-'+current])
  assert.equal(await execute('return document.querySelector(arguments[0]).innerText.includes("无外部引用") && document.querySelector(arguments[0]).innerText.includes("未登记人工验收")',['#execution-'+current]),true)
  assert.deepEqual(await flow(),before)
  assert.deepEqual(await call('projects','detail',{project_id}),projectBefore)
  assert.deepEqual(await execute('return window.__b3Errors'),[])
  report.checks.push('B3: empty references and missing acceptance are explicit; 760px/125% layout fits; reads, navigation and copy leave all business records unchanged')
  await closeSession();await launch()
  assert.deepEqual(await flow(),before)
  report.checks.push('B3: saved reference text and all evidence relations survive restart in the same isolated v5 database')
  report.b3={...key,old,current,fixed,failed,checks:'passed'}
}
