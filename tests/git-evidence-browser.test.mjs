// 通过真实浏览器操作证据界面；只模拟 IPC，原生选择和数据库由对应 Rust/Tauri 验证覆盖。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {FlowPanel} from '/lifecycle/FlowPanel.tsx'
const root=createRoot(document.getElementById('root'))
const ok=value=>({ok:true,value})
window.calls=[]
const key={project_id:'p',task_id:'t'}, task={...key,id:'t',title:'隔离任务',status:'VERIFIED',work_epoch:1,revision:4,current_execution_id:'e'}
const execution={...key,id:'e',work_epoch:1,actor:'人工',outcome:'SUCCESS',summary:'实现',state:'v1',created_at:'2026-11-20'}
const verifications=['原验证','补充验证'].map((scope,i)=>({id:'v'+i,execution_id:'e',method:'TEST',scope,state:'v1',passed:1,covers_scope:1,notes:'真实依据',references:'',created_at:'2026-11-20'}))
const file={id:'file',execution_id:'e',verification_id:'v0',relative_path:'报告.txt',status:'OK',sha256:'a'.repeat(64),size_bytes:3,modified_at:'2026-11-20T01:00:00Z',checked_at:'2026-11-20T01:00:00Z'}
const data={task,executions:[execution],verifications,acceptances:[],snapshots:[],git_evidence:[],execution_commits:[],verification_relations:[],file_fingerprints:[]}
const observed={kind:'CHANGED',message:'提交已变化，请人工判断',token:'token',reviewed:null,current:{branch:'main',commit:'latest',checked_at:'2026-11-20',files:[],summary:{files:0}}}
let failRead=false
const method=(name,handler)=>async input=>{window.calls.push([name,input]);return handler(input)}
window.projectHub={flow:{
 detail:method('detail',()=>{if(failRead){failRead=false;return {ok:false,error:{code:'STORAGE_ERROR',message:'读取测试失败'}}}return ok(structuredClone(data))}),
 saveGitBaseline:method('baseline',()=>{data.git_evidence.push({id:'baseline',work_epoch:1,capture_kind:'BEFORE_EXECUTION',repository_kind:'UNBOUND',checked_at:'2026-11-20',files_json:'[]',summary_json:'{}',dirty:null});failRead=true;return ok({id:'baseline'})}),
 compareGit:method('compare',()=>ok({diff:null,message:'历史未提交内容无法重建'})),
 linkCommit:method('link',input=>{data.execution_commits.push({...input,id:'link',linked_at:'2026-11-20'});return ok({id:'link'})}),
 relateVerification:method('relate',input=>{data.verification_relations.push({...input,id:'relation',created_at:'2026-11-20'});return ok({id:'relation'})}),
 observeGit:method('observe',()=>ok(observed)),
 reviewGit:method('review',input=>{observed.reviewed={id:'review',decision:input.decision,note:input.note,created_at:'2026-11-20T02:00:00Z'};return ok(observed.reviewed)}),
 pickFingerprint:method('pick',()=>{if(!window.allowPick)return ok(null);data.file_fingerprints.push(file);return ok({id:file.id})}),
 recheckFingerprint:method('check',()=>ok({kind:'CHANGED',current:{...file,sha256:'b'.repeat(64)}}))
},data:{gitHistory:method('gitHistory',()=>ok({message:'已读取提交',commits:[{id:'commit',short_id:'short',summary:'提交概要'}],next_cursor:null}))}}
root.render(React.createElement(FlowPanel,{projectId:'p',taskId:'t',initialSection:'results',onClose(){}}))
`

test('Git evidence history, human review, and fingerprint recheck through browser controls',{timeout:60000},async()=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const server=await createServer({server:{host:'127.0.0.1',port:12000},logLevel:'error',plugins:[{
  name:'git-evidence-test',resolveId(id){if(id==='/__evidence.js')return '\0evidence-harness'},load(id){if(id==='\0evidence-harness')return harness},
  configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!=='/__evidence')return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__evidence','<!doctype html><div id="root"></div><script type="module" src="/__evidence.js"></script>'))})},
 }]})
 let browser
 try{
  await server.listen()
  const {port}=server.httpServer.address()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage(); page.setDefaultTimeout(6000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto('http://127.0.0.1:'+port+'/__evidence')
  await page.getByRole('button',{name:'记录执行前状态'}).click()
  await page.getByRole('alert').filter({hasText:'已保存，但读取失败'}).waitFor()
  await page.getByRole('button',{name:'只重读已保存证据'}).click()
  await page.getByText('当前轮次最近的执行前记录：未关联目录',{exact:false}).waitFor()
  assert.equal(await page.evaluate(()=>window.calls.filter(([name])=>name==='baseline').length),1)
  await page.getByRole('button',{name:'历史',exact:true}).click()
  await page.locator('[data-execution-id="e"] > summary').click()
  const evidence=page.getByRole('region',{name:'执行 Git 证据'})
  await evidence.getByText('登记执行时 Git 状态：未记录。',{exact:true}).waitFor()
  await evidence.getByRole('button',{name:'比较前后已提交变化'}).click()
  await evidence.getByText('历史未提交内容无法重建',{exact:true}).waitFor()
  await evidence.getByRole('button',{name:'从项目仓库选择提交'}).click()
  await evidence.getByLabel('关联提交').selectOption('commit')
  await evidence.getByRole('button',{name:'保存提交关系'}).click()
  await evidence.getByText('提交关系已保存。',{exact:true}).waitFor()
  const proof=page.locator('[data-verification-id="v0"]')
  await proof.getByRole('button',{name:'检查当前 Git 是否变化'}).click()
  await proof.locator('textarea').filter({visible:true}).fill('不涉及此验证')
  await proof.getByRole('button',{name:'保存人工复核判断'}).click()
  await proof.getByText('此变化已复核：与本次验证无关',{exact:false}).waitFor()
  await proof.getByText('追加重复／补充注记',{exact:true}).click()
  await proof.getByLabel('同执行的关联验证').selectOption('v1')
  await proof.locator('textarea').filter({visible:true}).fill('覆盖补充场景')
  await proof.getByRole('button',{name:'保存验证关系注记'}).click()
  await proof.getByText('验证关系注记已保存。',{exact:true}).waitFor()
  const relation=proof.getByRole('link',{name:/补充验证/})
  await relation.click();await relation.click()
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'verification-v1')
  assert.equal(await page.evaluate(()=>location.hash),'')
  const pick=proof.getByRole('button',{name:'选择项目内文件并保存指纹'})
  await pick.click();await proof.getByText('未采集文件指纹。',{exact:true}).waitFor()
  await page.evaluate(()=>window.allowPick=true);await pick.click()
  await proof.getByText('报告.txt · 已采集',{exact:true}).click()
  await proof.getByRole('button',{name:'复核此文件'}).click()
  await proof.getByText('文件指纹或元数据发生变化',{exact:true}).waitFor()
  const calls=await page.evaluate(()=>window.calls)
  assert.equal(calls.find(([name])=>name==='link')[1].commit_hash,'commit')
  assert.equal(calls.find(([name])=>name==='review')[1].observation_token,'token')
  assert.equal(calls.find(([name])=>name==='relate')[1].related_verification_id,'v1')
  assert.ok(calls.filter(([name])=>name==='pick').every(([,input])=>!('path' in input)))
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
