import {expect,it,vi} from 'vitest'
import {spawnSync} from 'node:child_process'
import {mkdir,mkdtemp,copyFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'

const helperUrl=new URL('../scripts/lib/cli-safety.mjs',import.meta.url).href

it('检查 CLI 安全能力时只接受明确标识，异常一律拒绝',async()=>{
 const {assertCliSafety}=await import(helperUrl)
 const safe=vi.fn().mockResolvedValue({stdout:'projecthub-cli-live-safety-v1\r\n'})
 await expect(assertCliSafety('safe-cli',safe)).resolves.toBeUndefined()
 expect(safe).toHaveBeenCalledWith('safe-cli',['--cli-safety-version'],expect.objectContaining({timeout:5000,maxBuffer:4096}))
 for(const execute of [vi.fn().mockResolvedValue({stdout:'old cli'}),vi.fn().mockRejectedValue(new Error('timeout'))]){
  await expect(assertCliSafety('old-cli',execute)).rejects.toThrow('已拒绝执行')
  expect(execute).toHaveBeenCalledTimes(1)
 }
})

// 真实二进制端到端验证需显式提供新旧二进制；CI 常规单测不依赖本机候选构建产物。
it.runIf(process.platform==='win32'&&!!process.env.PROJECTHUB_OLD_CLI_TEST&&!!process.env.PROJECTHUB_SAFE_CLI_TEST)('npm 包装入口拒绝旧 CLI，安全 CLI 可在隔离 test 库正常执行',async()=>{
 const parent=resolve('artifacts/tmp/tauri/cli-wrapper-tests')
 await mkdir(parent,{recursive:true})
 const root=await mkdtemp(join(parent,'case-'))
 const scripts=join(root,'scripts'),lib=join(scripts,'lib'),candidate=join(root,'release/tauri-v1.1.0-candidate')
 await mkdir(lib,{recursive:true});await mkdir(candidate,{recursive:true})
 await copyFile(resolve('scripts/tauri.mjs'),join(scripts,'tauri.mjs'))
 await copyFile(resolve('scripts/lib/cli-safety.mjs'),join(lib,'cli-safety.mjs'))
 await writeFile(join(root,'package.json'),JSON.stringify({name:'project-hub',version:'1.1.0'}))
 const cli=join(candidate,'projecthub-cli.exe')
 await copyFile(resolve(process.env.PROJECTHUB_OLD_CLI_TEST!),cli)
 const data=join(root,'artifacts/tmp/tauri/test-case')
 const args=[join(scripts,'tauri.mjs'),'cli','--profile=test',`--test-data-dir=${data}`,'projects:list']
 const old=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:15000})
 expect(old.status).toBe(1);expect(old.stderr).toContain('已拒绝执行')
 const {existsSync}=await import('node:fs')
 expect(existsSync(data)).toBe(false)
 await copyFile(resolve(process.env.PROJECTHUB_SAFE_CLI_TEST!),cli)
 const safe=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:15000})
 expect(safe.status,safe.stderr).toBe(0)
 expect(JSON.parse(safe.stdout)).toEqual({ok:true,value:[]})
 expect(existsSync(join(data,'project-hub.sqlite'))).toBe(true)
})
