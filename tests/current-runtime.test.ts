import {afterEach,expect,it,vi} from 'vitest'
import {spawnSync} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {installRuntimeBridge} from '../src/renderer/runtime/install'
const read=(path:string)=>readFileSync(resolve(path),'utf8')
afterEach(()=>vi.unstubAllGlobals())
it('active package has only Tauri entry points and no retired runtime dependencies',()=>{
 const pkg=JSON.parse(read('package.json'))
 for(const name of ['electron','electron-builder','electron-vite','better-sqlite3','@types/better-sqlite3','playwright'])expect({...pkg.dependencies,...pkg.devDependencies}).not.toHaveProperty(name)
 expect(pkg).not.toHaveProperty('main');expect(pkg.scripts).not.toHaveProperty('postinstall')
 expect(pkg.scripts.dev).toContain('scripts/tauri.mjs dev');expect(pkg.scripts.build).toContain('scripts/tauri.mjs build');expect(pkg.scripts.test).toBe('vitest run')
 for(const path of ['src/main','src/preload','electron-builder.yml','electron.vite.config.ts','vitest.ui.config.ts','vite.tauri.config.ts'])expect(existsSync(resolve(path)),path).toBe(false)
 expect(read('scripts/tauri.mjs')).toContain('vite.config.ts')
 expect(read('tsconfig.json')).not.toContain('electron.vite')
 expect(read('src/renderer/index.html')).not.toContain('__CSP__')
})
it('public smoke entry rejects private scenarios before loading desktop tools or creating data',()=>{
 const text=read('scripts/smoke-tauri.mjs')
 expect(text).not.toContain('smoke-batch-d-real.mjs')
 expect(text).not.toContain('PROJECT_HUB_REAL_V049')
 const result=spawnSync(process.execPath,['scripts/smoke-tauri.mjs','--batch-d-real'],{encoding:'utf8',timeout:10000})
 expect(result.error).toBeUndefined()
 expect(result.status).toBe(1)
 expect(result.stderr).toContain('Unknown smoke option: --batch-d-real')
 expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
 expect(result.stderr).not.toContain('ENOENT')
})
it('smoke schema expectations match current and explicitly selected legacy releases',async()=>{
 const helpersUrl=new URL('../scripts/lib/tauri-acceptance.mjs',import.meta.url).href
 const {expectedSmokeSchemaVersion}=await import(helpersUrl)
 const schema=Number(/SCHEMA_VERSION: i64 = (\d+)/.exec(read('src-tauri/src/database.rs'))?.[1])
 expect(expectedSmokeSchemaVersion('1.0.0','base')).toBe(schema)
 expect(expectedSmokeSchemaVersion('1.0.0','native')).toBe(schema)
 expect(expectedSmokeSchemaVersion('1.0.0','u1')).toBe(schema)
 expect(expectedSmokeSchemaVersion('1.1.0','base')).toBe(schema)
 expect(expectedSmokeSchemaVersion('0.4.0','base')).toBe(10)
 expect(expectedSmokeSchemaVersion('0.3.0','base')).toBe(6)
 expect(expectedSmokeSchemaVersion('0.2.0','base')).toBe(5)
 expect(expectedSmokeSchemaVersion('1.0.0','b4')).toBe(5)
 expect(expectedSmokeSchemaVersion('1.0.0','v03')).toBe(6)
 expect(expectedSmokeSchemaVersion('1.0.0','batch-c')).toBe(9)
 for(const scenario of ['batch-d','m1','m2','m3','m4'])expect(expectedSmokeSchemaVersion('0.4.0',scenario)).toBe(10)
})
it('installation always uses the Tauri command rather than a leftover preload API',async()=>{
 const old=vi.fn(),invoke=vi.fn().mockResolvedValue({ok:true,value:[]})
 const host={projectHub:{projects:{list:old}},__TAURI__:{core:{invoke}}}
 vi.stubGlobal('window',host);installRuntimeBridge()
 expect(await host.projectHub.projects.list()).toEqual({ok:true,value:[]})
 expect(invoke).toHaveBeenCalledWith('project_hub_invoke',{channel:'projects:list',input:null})
 expect(old).not.toHaveBeenCalled()
})
it('eval report uses the current Tauri runtime bridge',async()=>{
 const invoke=vi.fn().mockResolvedValue({ok:true,value:{mode:'live'}})
 vi.stubGlobal('window',{__TAURI__:{core:{invoke}}});installRuntimeBridge()
 expect(await window.projectHub.system.getEvalReport()).toEqual({ok:true,value:{mode:'live'}})
 expect(invoke).toHaveBeenCalledWith('project_hub_invoke',{channel:'system:eval-report',input:null})
})
it('without a Tauri runtime an obsolete API cannot silently report success',async()=>{
 const old=vi.fn().mockResolvedValue({ok:true,value:[]}),host={projectHub:{projects:{list:old}}}
 vi.stubGlobal('window',host);installRuntimeBridge()
 expect(await host.projectHub.projects.list()).toMatchObject({ok:false,error:{code:'STORAGE_ERROR'}})
 expect(old).not.toHaveBeenCalled()
})
it('edge driver resolver respects explicit PROJECT_HUB_EDGE_DRIVER override',async()=>{
 const helpersUrl=new URL('../scripts/lib/tauri-acceptance.mjs',import.meta.url).href
 const {resolveEdgeDriver}=await import(helpersUrl)
 const previous=process.env.PROJECT_HUB_EDGE_DRIVER
 process.env.PROJECT_HUB_EDGE_DRIVER='D:/custom/msedgedriver.exe'
 try{expect(await resolveEdgeDriver(process.cwd())).toBe(resolve('D:/custom/msedgedriver.exe'))}
 finally{if(previous===undefined)delete process.env.PROJECT_HUB_EDGE_DRIVER;else process.env.PROJECT_HUB_EDGE_DRIVER=previous}
})
