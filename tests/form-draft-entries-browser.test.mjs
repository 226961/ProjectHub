// 用真实 React 组件和浏览器 localStorage 验证三个补接的草稿入口；IPC 仅作可控测试桩。
// 运行前设置 PROJECTHUB_PLAYWRIGHT_MODULE；不访问 ProjectHub 正式数据库。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
import {createServer} from 'vite'

const harness=String.raw`
import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ProjectEditor} from '/projects/Editors.tsx'
import {ContextPage} from '/memory/ContextPage.tsx'
import {FlowPanel} from '/lifecycle/FlowPanel.tsx'
import {FormDraftProvider} from '/ui/FormDraft.tsx'
const root=createRoot(document.getElementById('root'))
const ok=value=>({ok:true,value})
const project={id:'p',name:'项目',directory:null,goal:'',tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:1,created_at:'',updated_at:'',current_phase_name:null,focus_task_title:null}
const detail={project,phases:[],tasks:[],requirements:[],history:[],action_summary:{memory:null,blocked_tasks:[],open_issue_count:0,open_issues:[]}}
const task={id:'t',project_id:'p',title:'交接任务',description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1,status:'IN_PROGRESS',block_reason:'',resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at:''}
const flow={task,snapshots:[],executions:[],verifications:[],acceptances:[]}
const context={body:'后端原始恢复正文',generated_at:'2026-12-01T00:00:00Z',source_refs:[],source_revision:1}
const retrieved={doc_id:1,source_type:'memory',source_id:'m1',content_hash:'a'.repeat(64),title:'历史约束',content:'必须保留检索内容',score:0.8,bm25_rank:1,vector_rank:null,truncated:false}
let contextReads=0
window.calls=[]
function record(name,input){
 window.calls.push({name,input})
 if(window.saveFailure===name)return Promise.reject(new Error('保存响应丢失'))
 if(window.saveRejection===name)return {ok:false,error:{code:'BUSINESS_RULE',message:'保存被明确拒绝'}}
 return ok({id:'saved-'+name})
}
window.projectHub={
 projects:{setProjectStatus:input=>record('project-status',input)},
 context:{draft:async()=>ok({...context,source_revision:window.contextRevision??1,body:++contextReads===1?'后端原始恢复正文':'自动刷新后的正文'}),save:input=>record('context',input),
  retrieve:async input=>{
   window.calls.push({name:'retrieve',input})
   return ok({items:[retrieved],used_tokens:10,token_budget:1200,usage:{mode:'BM25_ONLY',embedding_model:null,embedded_count:0,input_tokens:0,latency_ms:1,fallback_reason:null,...window.retrievalUsage}})
  },list:async()=>ok([]),detail:async()=>ok(null)},
 receipts:{read:async input=>{window.calls.push({name:'receipt',input});return window.receiptCode?{ok:false,error:{code:window.receiptCode,message:window.receiptCode}}:ok({id:'saved-receipt'})}},
 memory:{sessions:async()=>ok([])},
 flow:{detail:async()=>ok(structuredClone(flow)),draft:async()=>ok('新自动生成交接'),saveSnapshot:input=>{flow.snapshots.push({id:'saved-snapshot',project_id:'p',task_id:'t',created_at:'2026-12-02',template_version:'1',body:input.body});return record('snapshot',input)},copySnapshot:async()=>ok(null),exportSnapshot:async()=>ok(true)}
}
window.mount=kind=>{
 window.calls=[];window.contextRefresh=window.contextRefresh??0
 let component
 if(kind==='project')component=React.createElement(ProjectEditor,{editor:{kind:'project-status'},detail,onCancel:()=>{},onSaved:async()=>{}})
 if(kind==='context')component=React.createElement(ContextPage,{projectId:'p',refreshToken:window.contextRefresh})
 if(kind==='snapshot')component=React.createElement(FlowPanel,{projectId:'p',taskId:'t',onClose:()=>{}})
 root.render(React.createElement(FormDraftProvider,{databasePath:'D:/Draft/ProjectHub.sqlite'},component))
}
window.unmount=()=>root.render(null)
window.testReset=()=>{localStorage.clear();window.calls=[];flow.snapshots=[]}
window.contextReadCount=()=>contextReads
window.drafts=()=>Object.keys(localStorage).filter(key=>key.startsWith('projecthub.form-draft.v1:')).map(key=>({key,value:JSON.parse(localStorage.getItem(key))}))
`

test('项目状态、上下文确认和交接快照保留真实输入与恢复入口',{timeout:60000},async t=>{
 const path=process.env.PROJECTHUB_PLAYWRIGHT_MODULE??createRequire(import.meta.url).resolve('playwright-core')
 const playwright=process.env.PROJECTHUB_PLAYWRIGHT_MODULE?await import(pathToFileURL(path).href):require('playwright-core')
 const {chromium}=playwright
 const route='/__draft-entries',entry='/__draft-entries.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'draft-entry-harness',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==route)return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(route,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))})}}]})
 let browser
 try{
  await server.listen()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage();page.setDefaultTimeout(6000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  const url=new URL(route,server.resolvedUrls.local[0]).href
  await page.goto(url)
  const recovery=page.getByRole('region',{name:'恢复本地草稿'})
  const button=name=>page.getByRole('button',{name,exact:true})
  async function mount(kind){await page.waitForFunction(()=>typeof window.mount==='function');await page.evaluate(kind=>window.mount(kind),kind)}
  async function restart(kind){await page.reload();await mount(kind);await recovery.waitFor()}
  async function drafts(){return page.evaluate(()=>window.drafts())}
  async function clear(){await page.goto(url);await page.evaluate(()=>window.testReset())}

   await t.test('项目状态选择在重载后恢复并可以保存',async()=>{
   await clear();await mount('project')
   await page.getByLabel('项目状态',{exact:true}).selectOption('PAUSED')
   await page.waitForFunction(()=>window.drafts()[0]?.value.values.status==='PAUSED')
   await restart('project')
   assert.equal(await page.getByLabel('项目状态',{exact:true}).inputValue(),'ACTIVE')
   await button('恢复草稿').click()
   assert.equal(await page.getByLabel('项目状态',{exact:true}).inputValue(),'PAUSED')
   await button('确认项目状态').click()
   await page.waitForFunction(()=>window.calls.some(call=>call.name==='project-status'))
   assert.equal(await page.evaluate(()=>window.calls[0].input.status),'PAUSED')
  })

  await t.test('项目状态提交中断后可查回执，不重复写入',async()=>{
   await clear();await mount('project')
   await page.evaluate(()=>{window.saveFailure='project-status';window.receiptCode='NOT_FOUND'})
   await page.getByLabel('项目状态',{exact:true}).selectOption('PAUSED')
   await button('确认项目状态').click()
   await page.getByRole('alert').filter({hasText:/保存响应/}).waitFor()
   const [stored]=await drafts()
   assert.ok(stored.value.submission)
   await restart('project')
   await button('查询上次保存结果').click()
   await page.waitForFunction(()=>window.drafts().length===0)
   const calls=await page.evaluate(()=>window.calls)
   assert.deepEqual(calls,[{name:'receipt',input:{operation:'project.status',request_id:stored.value.submission.requestId,project_id:'p'}}])
   assert.equal(await page.getByLabel('项目状态',{exact:true}).isEnabled(),true)
  })

  await t.test('项目状态回执未找到时，恢复后沿用原请求号保存',async()=>{
   await clear();await mount('project')
   await page.evaluate(()=>{window.saveFailure='project-status';window.receiptCode='NOT_FOUND'})
   await page.getByLabel('项目状态',{exact:true}).selectOption('PAUSED')
   await button('确认项目状态').click()
   await page.getByRole('alert').filter({hasText:/保存响应/}).waitFor()
   const [stored]=await drafts()
   await page.reload();await page.evaluate(()=>{window.receiptCode='NOT_FOUND'});await mount('project')
   await button('查询上次保存结果').click()
   await page.getByText('未查到上次请求的保存回执。可恢复输入，复核后再手动保存。',{exact:true}).waitFor()
   assert.equal(await page.evaluate(()=>window.calls.some(call=>call.name==='project-status')),false)
   await button('恢复草稿').click()
   await button('确认项目状态').click()
   await page.waitForFunction(()=>window.drafts().length===0)
   const call=await page.evaluate(()=>window.calls.find(call=>call.name==='project-status'))
   assert.equal(call.input.request_id,stored.value.submission.requestId)
   assert.equal(call.input.status,'PAUSED')
  })

  await t.test('上下文提交中断后跨修订查回执，不重复保存',async()=>{
   await clear();await mount('context')
   await page.evaluate(()=>{window.saveFailure='context';window.receiptCode='NOT_FOUND'})
   await page.getByRole('checkbox',{name:/我已核对/}).check()
   await button('确认并保存上下文快照').click()
   await page.getByRole('alert').filter({hasText:/保存响应/}).waitFor()
   const [stored]=await drafts()
   assert.ok(stored.value.submission)
   await page.reload();await page.evaluate(()=>{window.contextRevision=2});await mount('context')
   await recovery.waitFor()
   await button('查询上次保存结果').click()
   await page.waitForFunction(()=>window.drafts().length===0)
   const calls=await page.evaluate(()=>window.calls)
   assert.deepEqual(calls,[{name:'receipt',input:{operation:'context.save',request_id:stored.value.submission.requestId,project_id:'p'}}])
   await page.getByText('上下文快照已保存，正文与来源保持不变。',{exact:true}).waitFor()
  })

  await t.test('上下文业务拒绝后可以继续编辑，不遗留未确认标记',async()=>{
   await clear();await mount('context')
   await page.evaluate(()=>{window.saveRejection='context'})
   await page.getByRole('checkbox',{name:/我已核对/}).check()
   await button('确认并保存上下文快照').click()
   await page.getByRole('alert').filter({hasText:'保存被明确拒绝'}).waitFor()
   assert.equal((await drafts())[0]?.value.submission,undefined)
   assert.equal(await page.getByRole('checkbox',{name:/我已核对/}).isEnabled(),true)
   assert.equal(await page.evaluate(()=>window.calls.filter(call=>call.name==='receipt').length),0)
  })

  await t.test('上下文检索追加跨修订恢复，确认勾选不自动恢复',async()=>{
   await clear();await mount('context')
   await page.getByLabel('检索问题',{exact:true}).fill('历史约束')
   await button('检索关联历史').click()
   await page.locator('section[aria-label="检索关联历史"] details summary').click()
   await page.getByText('必须保留检索内容',{exact:true}).waitFor()
   await button('加入草稿').click()
   await page.waitForFunction(()=>window.drafts()[0]?.value.values.retrieved?.[0]?.source_id==='m1')
   await page.evaluate(()=>{window.contextRefresh++;window.mount('context')})
   await page.waitForTimeout(150)
   assert.equal(await page.evaluate(()=>window.contextReadCount()),1,'未保存的检索追加不应触发后端草稿刷新')
   await page.reload();await page.evaluate(()=>{window.contextRevision=2});await mount('context')
   await recovery.waitFor()
   await recovery.getByText('当前对象已变化。',{exact:false}).waitFor()
   await button('已核对变化，恢复输入').click()
   assert.equal(await page.locator('pre[role="region"][aria-label="后端原文草稿"]').innerText().then(text=>text.includes('必须保留检索内容')),true)
   assert.equal(await page.getByRole('checkbox',{name:/我已核对/}).isChecked(),false)
   await page.getByRole('checkbox',{name:/我已核对/}).check()
   await button('确认并保存上下文快照').click()
   await page.waitForFunction(()=>window.calls.some(call=>call.name==='context'))
   const call=await page.evaluate(()=>window.calls.find(call=>call.name==='context'))
   assert.match(call.input.draft.body,/必须保留检索内容/)
  })

  await t.test('历史检索独立展示远程外发许可与实际检索模式',async()=>{
   await clear();await mount('context')
   const panel=page.getByRole('region',{name:'检索关联历史',exact:true})
   const consent=panel.getByRole('checkbox')
   const search=panel.getByRole('button',{name:'检索关联历史',exact:true})
   await consent.waitFor()
   assert.equal(await consent.isChecked(),false)
   const disclosure=await consent.evaluate(input=>input.labels[0].innerText)

   await page.evaluate(()=>{window.retrievalUsage={mode:'HYBRID',embedding_model:'synthetic-local',embedded_count:1}})
   await panel.getByLabel('检索问题',{exact:true}).fill('历史约束')
   await search.click()
   await panel.getByText(/^混合检索 · 1 条/).waitFor()

   await consent.check()
   const fallback='本地向量不可用，已降级为本地全文检索'
   await page.evaluate(reason=>{window.retrievalUsage={fallback_reason:reason}},fallback)
   await search.click()
   await panel.getByText(/^本地 BM25 · 1 条/).filter({hasText:fallback}).waitFor()

   const requests=await page.evaluate(()=>window.calls.filter(call=>call.name==='retrieve').map(({input})=>[input.query,input.allow_remote_embedding]))
   assert.deepEqual(requests,[['历史约束',false],['历史约束',true]])
   assert.match(disclosure,/不勾选时不外发，仍可使用已配置的本地向量/)
  })

  await t.test('旧版按修订存储的上下文草稿仍可在新修订下恢复',async()=>{
   await clear()
   await page.evaluate(()=>{
    const database='d:/draft/projecthub.sqlite'
    // 不同数据库、项目的旧草稿不能被当前项目读到。
    for(const [db,project,revision] of [[database,'p','1'],[database,'other','2'],['d:/other/projecthub.sqlite','p','3']]){
     const key='projecthub.form-draft.v1:'+JSON.stringify([db,project,'context-confirmation',revision])
     localStorage.setItem(key,JSON.stringify({version:1,updatedAt:1,reference:JSON.stringify({generated_at:'2026-12-01T00:00:00Z',source_revision:1}),values:{retrieved:[{doc_id:1,source_type:'memory',source_id:'legacy',content_hash:'a'.repeat(64),title:'旧版约束',content:'旧修订留下的检索内容',score:0.8,bm25_rank:1,vector_rank:null,truncated:false}]}}))
    }
    window.contextRevision=2
   })
   await mount('context');await recovery.waitFor()
   await button('已核对变化，恢复输入').click()
   assert.match(await page.locator('pre[aria-label="后端原文草稿"]').innerText(),/旧修订留下的检索内容/)
   assert.equal(await page.getByRole('checkbox',{name:/我已核对/}).isChecked(),false)
   await page.getByRole('checkbox',{name:/我已核对/}).check()
   await button('确认并保存上下文快照').click()
   await page.getByText('上下文快照已保存，正文与来源保持不变。',{exact:true}).waitFor()
   const remaining=await drafts()
   assert.equal(remaining.length,2)
   assert.ok(remaining.every(item=>!item.key.includes('"p","context-confirmation","1"')))
  })

  await t.test('交接草稿未点生成即可恢复，页签直接切换并保留关闭保护',async()=>{
   await clear();await mount('snapshot')
   await button('生成最新交接草稿').click()
   await page.getByRole('textbox',{name:'交接正文',exact:true}).fill('强退前编辑的交接正文')
   await page.waitForFunction(()=>window.drafts()[0]?.value.values==='强退前编辑的交接正文')
   await restart('snapshot')
   assert.equal(await page.getByRole('textbox',{name:'交接正文',exact:true}).count(),0)
   assert.equal(await page.evaluate(()=>window.calls.length),0)
   assert.equal(await button('生成最新交接草稿').isDisabled(),true,'存在待恢复草稿时禁用生成入口')
   await button('恢复草稿').click()
   assert.equal(await button('生成最新交接草稿').isDisabled(),false,'恢复输入后重新启用生成入口')
   assert.equal(await page.getByRole('textbox',{name:'交接正文',exact:true}).inputValue(),'强退前编辑的交接正文')
   await button('历史').click()
   assert.equal(await button('继续编辑').count(),0)
   await page.getByRole('region',{name:'任务历史',exact:true}).waitFor()
   await button('执行与验收').click()
   assert.equal(await button('继续编辑').count(),0)
   await button('要求与依据').click()
   assert.equal(await page.getByRole('textbox',{name:'交接正文',exact:true}).inputValue(),'强退前编辑的交接正文')
   await button('返回列表').click()
   await button('继续编辑').click()
   await button('生成最新交接草稿').click()
   await button('继续编辑').click()
   assert.equal(await page.getByRole('textbox',{name:'交接正文',exact:true}).inputValue(),'强退前编辑的交接正文')
   await button('保存快照').click()
   await page.getByText('快照已保存；可复制或导出。',{exact:false}).waitFor()
   const call=await page.evaluate(()=>window.calls.find(call=>call.name==='snapshot'))
   assert.equal(call.input.body,'强退前编辑的交接正文')
  })

  await t.test('交接正文清空仍能重写，确认取消后清理输入和脏状态',async()=>{
   await clear();await mount('snapshot')
   await button('生成最新交接草稿').click()
   const body=page.getByRole('textbox',{name:'交接正文',exact:true})
   await body.fill('')
   assert.equal(await body.count(),1)
   assert.equal(await button('保存快照').isDisabled(),true)
   await body.fill('清空后重新输入')
   await page.waitForFunction(()=>window.drafts()[0]?.value.values==='清空后重新输入')
   await button('取消编辑（不保存）').first().click()
   await button('放弃未保存内容').click()
   await body.waitFor({state:'detached'})
   await page.waitForFunction(()=>window.drafts().length===0)
   await button('历史').click();await button('要求与依据').click()
   assert.equal(await button('继续编辑').count(),0)
   await button('生成最新交接草稿').click()
   assert.equal(await body.inputValue(),'新自动生成交接')
  })

  await t.test('丢弃待恢复交接草稿后允许重新生成',async()=>{
   await clear();await mount('snapshot')
   await button('生成最新交接草稿').click()
   await page.getByRole('textbox',{name:'交接正文',exact:true}).fill('准备丢弃的交接正文')
   await page.waitForFunction(()=>window.drafts()[0]?.value.values==='准备丢弃的交接正文')
   await restart('snapshot')
   await button('丢弃本地草稿').click();await button('确认丢弃本地草稿').click()
   await button('生成最新交接草稿').waitFor()
   assert.equal(await button('生成最新交接草稿').isEnabled(),true)
   await button('生成最新交接草稿').click()
   assert.equal(await page.getByRole('textbox',{name:'交接正文',exact:true}).inputValue(),'新自动生成交接')
  })
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
