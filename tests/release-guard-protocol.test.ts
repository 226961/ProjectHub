import {expect,it} from 'vitest'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

const helperUrl=new URL('../scripts/lib/release-guard.mjs',import.meta.url).href
const operation='8b630f58-1eea-4f7e-a2ae-c08bbfdb47ca'

/** 模拟守卫的标准流和退出事件，不触碰正式数据。 */
function fakeChild(){
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null as number|null,signalCode:null as string|null})
 return child
}

it('收到正确 ready 后发送取消，并等待确认及正常退出',async()=>{
 const {startReleaseGuard}=await import(helperUrl)
 const child=fakeChild()
 const start=startReleaseGuard('cli','root',operation,{spawnProcess:()=>child,timeout:1000})
 child.stdout.write(JSON.stringify({version:1,operation,status:'ready',schema_version:12,snapshot:'isolated'})+'\n')
 const guard=await start
 expect(guard.ready.snapshot).toBe('isolated')
 let input='';child.stdin.on('data',(bytes:Buffer)=>{input+=bytes.toString()})
 const closing=guard.abort()
 child.stdout.write(JSON.stringify({version:1,operation,status:'aborted'})+'\n')
 child.exitCode=0;child.emit('close',0,null)
 await closing
 expect(JSON.parse(input)).toEqual({version:1,operation,action:'abort'})
})

it('拒绝非法消息、提前退出与超时',async()=>{
 const {startReleaseGuard}=await import(helperUrl)
 for(const scenario of ['invalid','exit','timeout']){
  const child=fakeChild()
  const pending=startReleaseGuard('cli','root',operation,{spawnProcess:()=>child,timeout:30})
  const checked=expect(pending).rejects.toThrow()
  if(scenario==='invalid')child.stdout.write('{"version":1,"status":"ready"}\n')
  if(scenario==='exit'){child.exitCode=1;child.emit('close',1,null)}
  await checked
 }
})

it('提交确认缺失时按结果未知处理，不自动重试',async()=>{
 const {startReleaseGuard}=await import(helperUrl)
 const child=fakeChild()
 const pending=startReleaseGuard('cli','root',operation,{spawnProcess:()=>child,timeout:1000})
 child.stdout.write(JSON.stringify({version:1,operation,status:'ready',schema_version:12,snapshot:'isolated'})+'\n')
 const guard=await pending
 let input='';child.stdin.on('data',(bytes:Buffer)=>{input+=bytes.toString()})
 const result=guard.commit({releaseVersion:'1.1.0',executableSha256:'a',cliSha256:'b',mcpSha256:'m',launcherSha256:'c'})
 child.exitCode=1;child.emit('close',1,null)
 await expect(result).rejects.toThrow('结果未知')
 expect(JSON.parse(input)).toMatchObject({action:'commit',mcp_sha256:'m'})
 await expect(guard.commit({})).rejects.toThrow()
})

it('守卫提前退出后不能声称取消成功',async()=>{
 const {startReleaseGuard}=await import(helperUrl)
 const child=fakeChild()
 const pending=startReleaseGuard('cli','root',operation,{spawnProcess:()=>child,timeout:1000})
 child.stdout.write(JSON.stringify({version:1,operation,status:'ready',schema_version:12,snapshot:'isolated'})+'\n')
 const guard=await pending
 child.exitCode=1;child.emit('close',1,null)
 await expect(guard.abort()).rejects.toThrow('提前退出')
})
