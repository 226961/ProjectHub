// 验证第四批五类表单的回执接线：以 IssueForm 为代表核对 operation/归属参数与错误码保真。
// 正常写入、NOT_FOUND 重放等公共语义由 save-receipt-browser.test.mjs 覆盖；此处只测接线。
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {IssueForm} from '/memory/MemoryPage.tsx'
const root=createRoot(document.getElementById('root'))
let generation=0
window.mount=options=>{
 window.saveCalls=[];window.readCalls=[];window.savedCalls=[]
 window.projectHub={
  memory:{saveIssue:async payload=>{window.saveCalls.push(structuredClone(payload));return options.save.shift()??{ok:true,value:{id:'issue-1'}}}},
  receipts:{read:async input=>{window.readCalls.push(structuredClone(input));return options.receipts.shift()??{ok:true,value:{id:'issue-1'}}}},
 }
 root.render(React.createElement(IssueForm,{key:++generation,projectId:'project-1',onCancel(){},onSaved:async id=>{window.savedCalls.push(id)},onStateChange(){}}))
}
`

test('新增类表单的回执接线与错误码保真',{timeout:60000},async t=>{
 const path=process.env.PROJECTHUB_PLAYWRIGHT_MODULE
 assert.ok(path,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(path).href)
 const page='/__wiring',entry='/__wiring.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'wiring',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==page)return next();try{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(page,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))}catch(error){next(error)}})}}]})
 let browser
 try{
  await server.listen();const exe=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{channel:'msedge'})})
  const tab=await browser.newPage();tab.setDefaultTimeout(6000)
  const errors=[];tab.on('pageerror',error=>errors.push(error.message))
  await tab.goto(new URL(page,server.resolvedUrls.local[0]).href)
  await tab.waitForFunction(()=>typeof window.mount==='function')
  const mount=async options=>{await tab.evaluate(options=>window.mount(options),options);await tab.getByRole('button',{name:'保存问题',exact:true}).waitFor()}
  await t.test('响应丢失时按 operation 与项目归属只读查询回执，不重复写',async()=>{
   await mount({save:[{ok:false,error:{code:'STORAGE_ERROR',message:'连接中断'}}],receipts:[{ok:true,value:{id:'issue-1'}}]})
   await tab.getByLabel('问题标题（必填）',{exact:true}).fill('回执接线')
   await tab.getByRole('button',{name:'保存问题',exact:true}).click()
   await tab.waitForFunction(()=>window.savedCalls.length===1)
   const state=await tab.evaluate(()=>({saves:window.saveCalls,reads:window.readCalls}))
   assert.equal(state.saves.length,1)
   assert.equal(state.reads.length,1)
   assert.equal(state.reads[0].operation,'memory.issue-save')
   assert.equal(state.reads[0].project_id,'project-1')
   assert.equal(typeof state.reads[0].request_id,'string')
   assert.ok(state.reads[0].request_id.length>0)
  })
  await t.test('明确业务拒绝不查回执且错误码保真',async()=>{
   await mount({save:[{ok:false,error:{code:'BUSINESS_RULE',message:'业务规则拒绝'}}],receipts:[]})
   await tab.getByLabel('问题标题（必填）',{exact:true}).fill('拒绝用例')
   await tab.getByRole('button',{name:'保存问题',exact:true}).click()
   await tab.getByRole('alert').waitFor()
   const state=await tab.evaluate(()=>({saves:window.saveCalls,reads:window.readCalls}))
   assert.equal(state.saves.length,1)
   assert.equal(state.reads.length,0)
   assert.match(await tab.getByRole('alert').innerText(),/业务规则拒绝/)
  })
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
