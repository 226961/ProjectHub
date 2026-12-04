import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

/** 启动发布守卫并等待已完成快照的 ready；最终切换仅由持锁守卫执行。 */
export async function startReleaseGuard(executable,root,operation,{spawnProcess=spawn,timeout=30000}={}) {
 const child=spawnProcess(executable,['--release-guard-v1',root,operation],{stdio:['pipe','pipe','pipe'],windowsHide:true})
 let stderr='',ready=false,settled=false,aborted=false,committed=null,protocolError=null,action=null
 child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4096)})
 const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
 let resolveReady,rejectReady,resolveExit
 const readyPromise=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject})
 const exited=new Promise(resolve=>{resolveExit=resolve})
 const timer=setTimeout(()=>fail(new Error('发布守卫等待快照超时')),timeout)
 function fail(error){
  if(!settled){settled=true;clearTimeout(timer);rejectReady(error)}
  child.stdin.destroy()
 }
 child.stdin.on('error',error=>{if(!ready)fail(error)})
 child.on('error',error=>{fail(error);resolveExit({error})})
 child.on('close',(code,signal)=>{if(!ready)fail(new Error(`发布守卫提前退出：${code??signal} ${stderr}`));resolveExit({code,signal})})
 lines.on('line',line=>{
  try {
   if(Buffer.byteLength(line,'utf8')>4096)throw new Error('发布守卫消息过长')
   const value=JSON.parse(line)
   if(value.version!==1||value.operation!==operation)throw new Error('发布守卫消息身份无效')
   if(!ready){
    if(settled||value.status!=='ready'||!Number.isInteger(value.schema_version)||typeof value.snapshot!=='string')throw new Error('发布守卫 ready 消息无效')
    ready=true;settled=true;clearTimeout(timer);resolveReady(value)
   }else if(action==='abort'&&value.status==='aborted'&&!aborted){aborted=true}
   else if(action==='commit'&&value.status==='committed'&&!committed&&typeof value.directory==='string'){committed=value}
   else throw new Error('发布守卫状态消息无效')
  }catch(error){protocolError=error;fail(error)}
 })
 const result=await readyPromise
 return {
  ready:result,
  pid:child.pid,
  exited,
  /** 发送取消并等待守卫退出；守卫错误退出不能报告为成功。 */
  async abort(){
   if(child.exitCode!==null||child.signalCode!==null)throw new Error('发布守卫已提前退出')
   if(action)throw new Error('发布守卫指令已发送')
   action='abort'
   child.stdin.end(JSON.stringify({version:1,operation,action:'abort'})+'\n')
   let exitTimer
   const outcome=await Promise.race([exited,new Promise((_,reject)=>{exitTimer=setTimeout(()=>reject(new Error('发布守卫退出超时')),timeout)})]).finally(()=>clearTimeout(exitTimer))
   lines.close()
   if(outcome.code!==0||!aborted||protocolError)throw new Error(`发布守卫取消失败：${outcome.code??outcome.signal??outcome.error} ${protocolError??''} ${stderr}`)
  },
  /** 提交后若没有确认且正常退出，状态一律视为未知；调用者必须核对现场，不得自动重试。 */
  async commit({releaseVersion,executableSha256,cliSha256,mcpSha256,launcherSha256}){
   if(child.exitCode!==null||child.signalCode!==null||action)throw new Error('发布守卫已退出或指令已发送')
   action='commit'
   child.stdin.end(JSON.stringify({version:1,operation,action,release_version:releaseVersion,executable_sha256:executableSha256,cli_sha256:cliSha256,mcp_sha256:mcpSha256,launcher_sha256:launcherSha256})+'\n')
   let exitTimer
   try{
    const outcome=await Promise.race([exited,new Promise((_,reject)=>{exitTimer=setTimeout(()=>reject(new Error('等待切换确认超时')),timeout)})])
    if(outcome.code!==0||!committed||protocolError)throw new Error(`${outcome.code??outcome.signal??outcome.error} ${protocolError??''} ${stderr}`)
    return committed
   }catch(error){throw new Error(`发布切换结果未知，请核对入口和操作目录，禁止自动重试：${error}`)}
   finally{clearTimeout(exitTimer);lines.close()}
  },
 }
}
