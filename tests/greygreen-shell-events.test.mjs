import assert from 'node:assert/strict'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {createServer} from 'vite'

const harness=`
import React from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {Shell,usePageNavigationBlock} from '/ui/Shell.tsx'
import {SystemPage} from '/SystemPage.tsx'
const projects=[
 {id:'p1',name:'项目一',status:'ACTIVE'},
 {id:'p2',name:'项目二',status:'PAUSED'}
]
function Blocker({dirty}){usePageNavigationBlock(dirty,false);return null}
const root=createRoot(document.getElementById('root'))
window.calls={current:[],fallback:[]}
window.draw=({withCurrent=true,dirty=false,active='workspace',projectName='项目一',activeProjectId='p1'}={})=>{
 window.calls={current:[],fallback:[]}
 const props={active,projectName,projects,busy:false,breadcrumb:active==='history'?'任务历史':'项目概览',onNavigate:()=>{},onProject:id=>window.calls.fallback.push(id)}
 if(activeProjectId!==undefined)props.activeProjectId=activeProjectId
 if(withCurrent)props.onCurrentProject=id=>window.calls.current.push(id)
 flushSync(()=>{
  root.render(React.createElement(Shell,props,React.createElement(React.Fragment,null,React.createElement(Blocker,{dirty}),React.createElement('p',null,'内容'))))
 })
}
window.draw()
window.saved='原始文字'
window.failSave=false
window.failAiStats=true
window.projectHub={
 system:{
  getStatus:async()=>({ok:true,value:{appVersion:'1.0.0',packaged:false,runtimeVersion:'2',webviewVersion:'1',sqliteVersion:'3',schemaVersion:1,databasePath:'D:/test/database.sqlite'}}),
  getAiStats:async()=>window.failAiStats?{ok:false,error:{code:'STORAGE_ERROR',message:'模拟统计读取失败'}}:{ok:true,value:{total_calls:0}},
 },
 settings:{getStartupNote:async()=>({ok:true,value:window.saved}),setStartupNote:async({note})=>window.failSave?{ok:false,error:{code:'STORAGE_ERROR',message:'模拟保存失败'}}:(window.saved=note,{ok:true,value:null})}
}
window.drawSystem=()=>{
 root.render(React.createElement(Shell,{active:'system',projectName:null,projects:[],busy:false,breadcrumb:'系统信息',onNavigate:()=>{},onProject:()=>{}},React.createElement(SystemPage)))
}
`

test('项目选择和当前项目回跳只派发一次，并覆盖回调缺省路径',{timeout:60000},async()=>{
 const modulePath=process.env.PROJECTHUB_PLAYWRIGHT_MODULE
 assert.ok(modulePath,'需要 PROJECTHUB_PLAYWRIGHT_MODULE')
 const {chromium}=await import(pathToFileURL(modulePath).href)
 const route='/__greygreen-shell-events',entry='/__greygreen-shell-events.js'
 const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:12000},plugins:[{name:'greygreen-shell-events',resolveId:id=>id===entry?'\0'+entry:null,load:id=>id==='\0'+entry?harness:null,configureServer(server){server.middlewares.use(async(req,res,next)=>{if(req.url!==route)return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(route,`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`))})}}]})
 let browser
 try{
  await server.listen()
  const executable=process.env.PROJECTHUB_BROWSER_EXECUTABLE
  browser=await chromium.launch({headless:true,...(executable?{executablePath:executable}:{channel:'msedge'})})
  const page=await browser.newPage({viewport:{width:760,height:620}});page.setDefaultTimeout(8000)
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto(new URL(route,server.resolvedUrls.local[0]).href)
  const select=page.getByRole('combobox',{name:'切换当前项目'})
  const currentButton=page.getByRole('button',{name:'打开当前项目',exact:true})

  await select.selectOption('p2')
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:['p2'],fallback:[]})
  await currentButton.click()
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:['p2','p1'],fallback:[]})

  await page.evaluate(()=>window.draw({withCurrent:false,activeProjectId:'p1'}))
  await select.selectOption('p2')
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:[],fallback:['p2']})
  await currentButton.click()
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:[],fallback:['p2','p1']})

  await page.evaluate(()=>window.draw({withCurrent:true,active:'history',projectName:'历史记录归属',activeProjectId:null}))
  const unavailable=page.getByRole('button',{name:'当前项目不可用',exact:true})
  assert.equal(await unavailable.isDisabled(),true)
  assert.equal(await select.inputValue(),'')
  await select.selectOption('p2')
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:['p2'],fallback:[]})

  await page.evaluate(()=>window.draw({active:'workspace',activeProjectId:'p1'}))
  await currentButton.waitFor()
  await page.evaluate(()=>window.draw({withCurrent:true,dirty:true}))
  await select.selectOption('p2')
  await page.getByRole('alert').filter({hasText:'有未保存的输入'}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:[],fallback:[]})
  await page.getByRole('button',{name:'放弃未保存内容',exact:true}).click()
  assert.deepEqual(await page.evaluate(()=>window.calls),{current:['p2'],fallback:[]})
  assert.deepEqual(errors,[])
  await page.evaluate(()=>window.drawSystem())
  const note=page.getByRole('textbox',{name:'检查文字'})
  await page.getByRole('alert').filter({hasText:'模拟统计读取失败'}).waitFor()
  await note.fill('待保存文字')
  await page.evaluate(()=>{window.failAiStats=false})
  await page.getByRole('button',{name:'重试读取调用统计'}).click()
  await page.getByText('尚无 AI 核对或混合检索调用记录。').waitFor()
  assert.equal(await note.inputValue(),'待保存文字')
  await page.getByRole('button',{name:'项目总览',exact:true}).click()
  await page.getByRole('alert').filter({hasText:'有未保存的输入'}).waitFor()
  assert.equal(await note.inputValue(),'待保存文字')
  await page.getByRole('button',{name:'继续编辑',exact:true}).click()
  await page.evaluate(()=>{window.failSave=true})
  await page.getByRole('button',{name:'保存检查文字',exact:true}).click()
  await page.getByRole('alert').filter({hasText:'保存失败，输入已保留'}).waitFor()
  assert.equal(await note.inputValue(),'待保存文字')
  await page.evaluate(()=>{window.failSave=false})
  await page.getByRole('button',{name:'保存检查文字',exact:true}).click()
  await page.getByRole('status').filter({hasText:'已保存到 SQLite'}).waitFor()
  assert.equal(await page.evaluate(()=>window.saved),'待保存文字')
  await page.waitForFunction(()=>{
   const button=[...document.querySelectorAll('button')].find(element=>element.getAttribute('aria-label')==='项目总览')
   return button&&!button.disabled&&![...document.querySelectorAll('[role="alert"]')].some(element=>element.textContent.includes('有未保存的输入'))
  })
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true)
  await page.setViewportSize({width:390,height:700})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true)
  assert.deepEqual(errors,[])
 }finally{await browser?.close();await server.close()}
})
