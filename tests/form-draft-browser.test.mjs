// 复用已有 playwright-core；不新增依赖，不启动 Tauri 或业务数据库。
// PROJECTHUB_PLAYWRIGHT_MODULE 指向 playwright-core/index.mjs，可选 PROJECTHUB_BROWSER_EXECUTABLE。
// 用页面重载模拟崩溃或强退：React 不会走卸载清理，只能依赖已写入 localStorage 的草稿。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {FormPanel} from '/projects/FormPanel.tsx'
import {FormDraftProvider,useFormDraft} from '/ui/FormDraft.tsx'
const root=createRoot(document.getElementById('root'))
function outcome(kind){
 if(kind==='reject')throw new Error('transport disconnected')
 return kind==='saved'?{ok:true,value:{id:'saved-id'}}:{ok:false,error:{code:kind,message:kind}}
}
function Harness({options}){
 const [text,setText]=useState('原始输入')
 const payload={text,expected_revision:1}
 const draft=useFormDraft({scope:['project','note','item'],values:{text},reference:{revision:options.revision},restore:input=>setText(input.text)})
 const save=async requestId=>{window.saveCalls.push({requestId,payload:structuredClone(payload)});return outcome(options.save.shift()??'saved')}
 const readReceipt=async requestId=>{window.readCalls.push(requestId);return outcome(options.receipts.shift()??'NOT_FOUND')}
 return React.createElement(FormPanel,{title:'草稿表单',draft,payload,save,readReceipt,onSaved:async(id,requestId)=>{window.refreshCalls.push({id,requestId})},onCancel(){}},
  React.createElement('label',null,'内容',React.createElement('input',{value:text,onChange:event=>setText(event.target.value)})))
}
let generation=0
window.mount=options=>{
 window.saveCalls=[];window.readCalls=[];window.refreshCalls=[]
 const merged={databasePath:'D:/Test/ProjectHub.sqlite',revision:1,save:[],receipts:[],...options}
 root.render(React.createElement(FormDraftProvider,{key:++generation,databasePath:merged.databasePath},React.createElement(Harness,{options:merged})))
}
window.unmount=()=>root.render(null)
window.drafts=()=>Object.keys(localStorage).filter(key=>key.startsWith('projecthub.form-draft.v1:')).map(key=>({key,value:JSON.parse(localStorage.getItem(key))}))
`

test('form drafts survive restarts without silently resubmitting',{timeout:60000},async t=>{
 assert.ok(process.env.PROJECTHUB_PLAYWRIGHT_MODULE,'Set PROJECTHUB_PLAYWRIGHT_MODULE to playwright-core/index.mjs')
 const {chromium}=await import(pathToFileURL(process.env.PROJECTHUB_PLAYWRIGHT_MODULE).href)
 const server=await createServer({
  server:{host:'127.0.0.1',port:12000,strictPort:false},logLevel:'error',
  plugins:[{
   name:'draft-test-harness',
   resolveId(id){if(id==='/__draft-harness.js')return '\0draft-harness.js'},
   load(id){if(id==='\0draft-harness.js')return harness},
   configureServer(server){
    server.middlewares.use(async(req,res,next)=>{
     if(req.url!=='/__draft-test'){next();return}
     try{
      const html=await server.transformIndexHtml('/__draft-test','<!doctype html><html><body><div id="root"></div><script type="module" src="/__draft-harness.js"></script></body></html>')
      res.setHeader('Content-Type','text/html');res.end(html)
     }catch(error){next(error)}
    })
   },
  }],
 })
 let browser
 try{
  await server.listen()
  browser=await chromium.launch({headless:true,...(process.env.PROJECTHUB_BROWSER_EXECUTABLE?{executablePath:process.env.PROJECTHUB_BROWSER_EXECUTABLE}:{channel:'msedge'})})
  const page=await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  const url=new URL('/__draft-test',server.resolvedUrls.local[0]).href
  const button=name=>page.getByRole('button',{name,exact:true})
  const input=page.getByLabel('内容',{exact:true})
  const recovery=page.getByRole('region',{name:'恢复本地草稿'})
  const drafts=()=>page.evaluate(()=>window.drafts())
  const calls=()=>page.evaluate(()=>({saves:window.saveCalls,reads:window.readCalls,refreshes:window.refreshCalls}))
  async function open(options={}){
   await page.waitForFunction(()=>typeof window.mount==='function').catch(error=>{throw new Error(`${error.message}; browser errors: ${errors.join('; ')}`)})
   await page.evaluate(options=>window.mount(options),options)
   await input.waitFor()
  }
  /** 重载页面并重新挂载，等价于强退后重开：内存状态全部丢失，只剩本机存储。 */
  async function restart(options={}){await page.reload();await open(options)}
  async function fresh(){await page.goto(url);await page.evaluate(()=>localStorage.clear());await open()}
  async function typed(value){await input.fill(value);await page.waitForFunction(value=>window.drafts()[0]?.value.values.text===value,value)}

  await t.test('typing is kept across a restart and only restored on request',async()=>{
   await fresh();await typed('崩溃前的长文本')
   await restart()
   await recovery.waitFor()
   assert.equal(await input.inputValue(),'原始输入');assert.equal(await input.isDisabled(),true)
   await button('恢复草稿').click()
   assert.equal(await input.inputValue(),'崩溃前的长文本');assert.equal(await input.isDisabled(),false)
   await page.getByText('已恢复本地输入',{exact:false}).waitFor()
   assert.equal((await calls()).saves.length,0)
  })
  await t.test('a confirmed save removes the draft',async()=>{
   await button('保存').click();await page.waitForFunction(()=>window.refreshCalls.length===1)
   assert.equal((await calls()).saves.length,1);assert.deepEqual(await drafts(),[])
   await restart();assert.equal(await recovery.count(),0)
  })
  await t.test('reverting the input or leaving the form in-app removes its draft',async()=>{
   await fresh();await typed('临时修改')
   await input.fill('原始输入');await page.waitForFunction(()=>window.drafts().length===0)
   await typed('再次修改')
   // createRoot 的卸载是异步提交，等待表单消失后再核对存储。
   await page.evaluate(()=>window.unmount());await input.waitFor({state:'detached'});assert.deepEqual(await drafts(),[])
  })
  await t.test('drafts are isolated by database path',async()=>{
   await fresh();await typed('正式库输入')
   await restart({databasePath:'D:/Other/ProjectHub.sqlite'})
   assert.equal(await recovery.count(),0);assert.equal(await input.isDisabled(),false)
   await restart();await recovery.waitFor()
  })
  await t.test('a changed target is flagged before restoring',async()=>{
   await restart({revision:2})
   await recovery.getByText('当前对象已变化',{exact:false}).waitFor()
   await button('已核对变化，恢复输入').click()
   assert.equal(await input.inputValue(),'正式库输入')
  })
  await t.test('an unconfirmed save is resolved by receipt after restart without a second write',async()=>{
   await fresh();await typed('提交中断的输入')
   await page.evaluate(()=>window.mount({save:['reject'],receipts:['NOT_FOUND']}))
   await typed('提交中断的输入 2')
   await button('保存').click();await button('查询或安全重试原请求').waitFor()
   const [stored]=await drafts();assert.ok(stored.value.submission)
   await restart({receipts:['saved']})
   await recovery.getByText('上次提交结果未确认',{exact:false}).waitFor()
   assert.equal(await button('恢复草稿').count(),0)
   await button('查询上次保存结果').click();await page.waitForFunction(()=>window.refreshCalls.length===1)
   const state=await calls()
   assert.equal(state.saves.length,0);assert.deepEqual(state.reads,[stored.value.submission.requestId])
   assert.equal(state.refreshes[0].requestId,stored.value.submission.requestId)
   assert.deepEqual(await drafts(),[])
  })
  await t.test('a missing receipt allows restoring and resending with the original request id',async()=>{
   await fresh();await page.evaluate(()=>window.mount({save:['reject'],receipts:['NOT_FOUND']}))
   await typed('回执缺失的输入')
   await button('保存').click();await button('查询或安全重试原请求').waitFor()
   const [stored]=await drafts()
   await restart({receipts:['NOT_FOUND']})
   await button('查询上次保存结果').click()
   await page.getByText('未查到上次请求的保存回执',{exact:false}).waitFor()
   await button('恢复草稿').click();assert.equal(await input.inputValue(),'回执缺失的输入')
   await button('保存').click();await page.waitForFunction(()=>window.refreshCalls.length===1)
   const state=await calls()
   assert.equal(state.saves.length,1);assert.equal(state.saves[0].requestId,stored.value.submission.requestId)
   assert.deepEqual(await drafts(),[])
  })
  await t.test('a business rejection drops the pending-submission mark',async()=>{
   await fresh();await page.evaluate(()=>window.mount({save:['BUSINESS_RULE']}))
   await typed('被拒绝的输入')
   await button('保存').click();await page.getByRole('alert').filter({hasText:'BUSINESS_RULE'}).waitFor()
   const [stored]=await drafts();assert.equal(stored.value.submission,undefined);assert.equal(stored.value.values.text,'被拒绝的输入')
  })
  await t.test('a corrupt draft is reported, kept until discarded, then autosave resumes',async()=>{
   await fresh();await typed('将被损坏')
   await page.evaluate(()=>{const [{key}]=window.drafts();localStorage.setItem(key,'{')})
   await restart()
   await page.getByRole('alert').filter({hasText:'本地草稿已损坏'}).waitFor()
   assert.equal(await input.isDisabled(),false)
   await button('丢弃本机草稿并恢复自动保存').click();await button('确认丢弃本机草稿').click()
   assert.equal(await page.getByRole('alert').count(),0)
   await typed('重新开始')
  })
  assert.deepEqual(errors,[])
 }finally{
  await browser?.close()
  await server.close()
 }
})
