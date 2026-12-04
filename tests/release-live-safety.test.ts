import {expect,it} from 'vitest'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,copyFile,writeFile,readFile,readdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'

// 由 npm run test:rust 构建的真实 CLI；只在隔离目录中运行，不访问工作区正式数据。
const guardCli=resolve('artifacts/tmp/tauri/target/debug/projecthub-cli.exe')
const windows=process.platform==='win32'

/** 组装隔离发布根：真实候选 CLI、合成桌面程序、当前结构 live 库和旧启动器。 */
async function releaseRoot({includeMcp=true}:{includeMcp?:boolean}={}){
 expect(existsSync(guardCli),'需先执行 npm run test:rust 构建调试 CLI').toBe(true)
 const parent=resolve('artifacts/tmp/tauri/release-safety-tests')
 await mkdir(parent,{recursive:true})
 const root=await mkdtemp(join(parent,'case-'))
 await mkdir(join(root,'scripts/lib'),{recursive:true})
 await copyFile(resolve('scripts/tauri.mjs'),join(root,'scripts/tauri.mjs'))
 for(const name of ['cli-safety.mjs','release-guard.mjs'])await copyFile(resolve('scripts/lib',name),join(root,'scripts/lib',name))
 await writeFile(join(root,'package.json'),JSON.stringify({name:'project-hub',version:'1.1.0'}))
 const candidate=join(root,'release/tauri-v1.1.0-candidate')
 await mkdir(candidate,{recursive:true})
 await writeFile(join(candidate,'ProjectHubTauri.exe'),'synthetic desktop')
 if(includeMcp)await writeFile(join(candidate,'projecthub-mcp.exe'),'synthetic mcp')
 await copyFile(guardCli,join(candidate,'projecthub-cli.exe'))
 const created=spawnSync(guardCli,['--projecthub-root',root,'--profile','dev','system:status'],{encoding:'utf8',timeout:30000})
 expect(created.status,created.stdout+created.stderr).toBe(0)
 const live=join(root,'data/tauri/live')
 await mkdir(live,{recursive:true})
 await copyFile(join(root,'data/tauri/dev/project-hub.sqlite'),join(live,'project-hub.sqlite'))
 await writeFile(join(root,'启动 ProjectHub.cmd'),'original launcher')
 return root
}

const release=(root:string)=>spawnSync(process.execPath,[join(root,'scripts/tauri.mjs'),'release-live'],{cwd:root,encoding:'utf8',timeout:120000})

it.runIf(windows)('锁内快照后提交版本目录并切换启动器，保留旧入口和快照',async()=>{
 const root=await releaseRoot()
 const database=join(root,'data/tauri/live/project-hub.sqlite')
 const before=await readFile(database)
 const result=release(root)
 expect(result.status,result.stdout+result.stderr).toBe(0)
 const report=JSON.parse(result.stdout)
 expect(report.promoted).toBe(true)
 expect(await readFile(join(root,'release/tauri-v1.1.0/ProjectHubTauri.exe'),'utf8')).toBe('synthetic desktop')
 expect(await readFile(join(root,'release/tauri-v1.1.0/projecthub-mcp.exe'),'utf8')).toBe('synthetic mcp')
 expect(await readFile(join(root,'启动 ProjectHub.cmd'),'utf8')).toContain('release\\tauri-v1.1.0\\ProjectHubTauri.exe')
 expect(await readFile(report.previousLauncherBackup,'utf8')).toBe('original launcher')
 expect(existsSync(report.databaseSnapshot)).toBe(true)
 expect(await readFile(database)).toEqual(before)
 expect((await readdir(join(root,'release'))).filter(name=>name.startsWith('.stage-'))).toEqual([])
},180000)

it.runIf(windows)('缺少候选 MCP 时拒绝切换并保留旧入口',async()=>{
 const root=await releaseRoot({includeMcp:false})
 const result=release(root)
 expect(result.status).toBe(1)
 expect(await readFile(join(root,'启动 ProjectHub.cmd'),'utf8')).toBe('original launcher')
 expect(existsSync(join(root,'release/tauri-v1.1.0'))).toBe(false)
 expect(existsSync(join(root,'data/backups'))).toBe(false)
},180000)

it.runIf(windows)('目标版本已存在时拒绝发布，不创建快照也不改启动器',async()=>{
 const root=await releaseRoot()
 await mkdir(join(root,'release/tauri-v1.1.0'))
 await writeFile(join(root,'release/tauri-v1.1.0/ProjectHubTauri.exe'),'existing')
 const result=release(root)
 expect(result.status).toBe(1)
 expect(result.stderr).toContain('拒绝覆盖')
 expect(await readFile(join(root,'release/tauri-v1.1.0/ProjectHubTauri.exe'),'utf8')).toBe('existing')
 expect(await readFile(join(root,'启动 ProjectHub.cmd'),'utf8')).toBe('original launcher')
 expect(existsSync(join(root,'data/backups'))).toBe(false)
},180000)
