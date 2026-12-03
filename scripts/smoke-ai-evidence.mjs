import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'

/** 用回环上的 Chat Completions 测试桩验证真实 SDK 请求；不需要用户密钥或外部服务。 */
export async function startEvidenceStub(){
 const requests=[]
 const server=createServer(async(req,res)=>{
  try{
   const chunks=[]
   for await(const chunk of req)chunks.push(chunk)
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   await new Promise(resolve=>requests.push({path:req.url,method:req.method,body,reply(status=200){
    const result={verdict:'GAP',summary:'只验证了正常路径',covered_items:['正常保存'],missing_edges:[{item:'重复请求',reason:'缺少重复保存断言',severity:'HIGH'}],risk_warnings:[],suggested_commands:['npm test -- evidence']}
    res.writeHead(status,{'Content-Type':'application/json'})
    res.end(JSON.stringify(status===200?{id:'local-synthetic',model:'evidence-smoke',object:'chat.completion',created:1,choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(result)}}],usage:{prompt_tokens:50,completion_tokens:21,total_tokens:71}}:{error:{message:'synthetic upstream failure'}}))
    resolve()
   }}))
  }catch{res.writeHead(400).end()}
 })
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
 return {requests,env:{...process.env,PROJECTHUB_LLM_API_KEY:'local-test-only',PROJECTHUB_LLM_BASE_URL:`http://127.0.0.1:${server.address().port}/v1`,PROJECTHUB_LLM_MODEL:'evidence-smoke',NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'},close(){server.closeAllConnections();return new Promise(resolve=>server.close(resolve))}}
}

/** 在新隔离库中走一次实际登记表单、Rust IPC、Python SDK 和只读核对。 */
export async function aiEvidenceScenario({api,unwrap,execute,until,clickText,selectValue,fillLabel,checkLabel,capture,report,stub}){
 const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
 const save=(method,input)=>call('projects',method,{request_id:randomUUID(),...input})
 const name='2A 合成项目'
 const project_id=(await save('saveProject',{data:{name}})).id
 const phase_id=(await save('savePhase',{project_id,data:{name:'合成阶段'}})).id
 const task_id=(await save('saveTask',{project_id,data:{phase_id,title:'保存去重',scope:'登记表单',acceptance:'正常保存；重复请求不重复入库'}})).id
 const key={project_id,task_id},flow=()=>call('flow','detail',key)
 await save('transitionTask',{...key,expected_revision:1,status:'IN_PROGRESS'})
 await call('flow','record',{...key,request_id:randomUUID(),expected_revision:(await flow()).task.revision,execution:{actor:'隔离测试',outcome:'SUCCESS',summary:'实现保存去重',state:'synthetic-v1'}})
 const original=await flow()
 const waitText=(selector,text)=>until(()=>execute('return document.querySelector(arguments[0])?.innerText.includes(arguments[1])',[selector,text]))
 const panel='[aria-label="AI 证据核对"]'
 await clickText('nav[aria-label="主导航"] button','项目总览')
 await until(()=>execute('return !!document.querySelector("details[aria-label=全部项目] > summary")'))
 await execute('document.querySelector("details[aria-label=全部项目] > summary").click()')
 await until(()=>execute('return !!document.querySelector(arguments[0])',[`article[aria-label="项目：${name}"] h3 button`]))
 await clickText('article[aria-label="项目：'+name+'"] h3 button',name)
 await clickText('nav[aria-label="项目导航"] button','阶段与任务')
 await waitText('#task-'+task_id,'补充验证')
 await clickText('#task-'+task_id+' button','补充验证')
 await waitText(panel,'AI 核对')
 await selectValue('验证方式','TEST')
 await selectValue('验证结论（必选）','PASS')
 await fillLabel('验证范围（必填）','正常保存')
 await fillLabel('实际命令（可选）','npm test -- save')
 await fillLabel('实际观察与验证说明（必填）','只测了正常路径')
 // 不勾选外发同意时不会发送；直接走 IPC 携带人工验收也应被拒绝。
 assert.equal(await execute('return document.querySelector(arguments[0]+" button").disabled',[panel]),true)
 const draft={...key,expected_revision:original.task.revision,execution_id:original.task.current_execution_id,execution:null,verification:{method:'TEST',scope:'正常保存',command:'npm test -- save',passed:true,covers_scope:false,notes:'只测了正常路径',references:''}}
 assert.equal((await api('flow','checkEvidence',{...draft,acceptance:{passed:true}})).error.code,'INVALID_INPUT')
 assert.equal((await api('flow','checkEvidence',{...draft,expected_revision:1})).error.code,'CONFLICT')
 assert.equal(stub.requests.length,0)
 async function check(i){
  await checkLabel('同意将任务内容、执行摘要、验证草稿和 Git 文件统计发给已配置的模型服务（不会读取证据附件）')
  await clickText(panel+' button','AI 核对')
  return until(()=>stub.requests[i])
 }
 const first=await check(0)
 assert.equal(first.path,'/v1/chat/completions');assert.equal(first.method,'POST');assert.equal(first.body.model,'evidence-smoke')
 const prompt=JSON.parse(first.body.messages.find(message=>message.role==='user').content.split('```json\n')[1].split('\n```')[0])
 assert.equal(prompt.task.title,'保存去重');assert.equal(prompt.verification.notes,'只测了正常路径');assert.equal(prompt.execution.actor,'隔离测试')
 assert.deepEqual(prompt.retrieved_context,[]);assert.equal(prompt.git_diff.available,false)
 assert.equal(Object.hasOwn(prompt,'acceptance'),false);assert.equal(Object.hasOwn(prompt,'execution_id'),false)
 // 在模型仍等候时，其他请求和保存控件依然可用；重复核对会立即拒绝。
 assert.equal((await api('flow','checkEvidence',draft)).error.code,'AI_BUSY')
 assert.deepEqual(await flow(),original)
 assert.equal(await execute('return [...document.querySelectorAll("button")].find(b=>b.textContent==="保存结果记录").disabled'),false)
 first.reply()
 await waitText(panel,'发现验证缺口');await waitText(panel,'重复请求');await waitText(panel,'npm test -- evidence')
 await execute('document.querySelector(arguments[0]).scrollIntoView({block:"center"})',[panel])
 await capture('ai-evidence-gap')
 assert.deepEqual(await flow(),original)
 // 改草稿即隐藏旧建议；上游失败时保留草稿并允许正常登记。
 await fillLabel('实际观察与验证说明（必填）','补了观察，仍未测重复保存')
 assert.equal(await execute('return document.querySelector(arguments[0]).innerText.includes("发现验证缺口")',[panel]),false)
 const second=await check(1);second.reply(503)
 await waitText(panel,'模型调用失败')
 assert.deepEqual(await flow(),original)
 // 保留一项未返回的组合核对；正常保存必须在模型返回前完成，随后旧修订响应被丢弃。
 const combined={...draft,execution_id:null,execution:{actor:'组合草稿',outcome:'SUCCESS',summary:'待保存的执行',state:'synthetic-v2'}}
 await execute('window.projectHub.flow.checkEvidence(arguments[0]).then(reply=>{window.lateEvidence=reply})',[combined])
 const third=await until(()=>stub.requests[2])
 assert.ok(third.body.messages[1].content.includes('待保存的执行'))
 await clickText('button','保存结果记录')
 await until(async()=> (await flow()).verifications.length===1)
 const saved=await flow()
 assert.equal(saved.verifications[0].notes,'补了观察，仍未测重复保存')
 assert.equal(saved.executions.length,original.executions.length)
 assert.equal(saved.acceptances.length,0);assert.notEqual(saved.task.status,'ACCEPTED')
 third.reply()
 const late=await until(()=>execute('return window.lateEvidence ?? null'))
 assert.equal(late.error.code,'CONFLICT')
 assert.deepEqual(await flow(),saved)
 report.checks.push('2A: 真实桌面 → Rust → Python → 本机 Chat Completions 测试桩 → 缺口展示；核对未写库，模型等待和失败均不阻断人工保存')
 report.checks.push('2A: 未同意不发送，拒绝验收字段、并发核对及保存后的过期结果，当前执行与组合草稿均能送核对')
 report.uiEvidence=['ai-evidence-gap.png']
}
