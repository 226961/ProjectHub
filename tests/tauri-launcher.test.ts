import {expect,it} from 'vitest'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
it('daily launcher pins the current package version release and live profile without fallback or argument overrides',()=>{
 const {version}=JSON.parse(readFileSync(resolve('package.json'),'utf8'))
 const text=readFileSync(resolve('启动 ProjectHub.cmd'),'utf8')
 // 源码版本号先于正式程序升级：脚本可以仍指向已交付的旧版本，由 release:live 切换时改写；
 // 但必须锁定一个明确版本的正式目录，且不能指向尚未存在的更高版本。
 const pinned=/release\\tauri-v(\d+)\.(\d+)\.(\d+)\\ProjectHubTauri\.exe/.exec(text)
 expect(pinned).not.toBeNull()
 const order=([major=0,minor=0,patch=0]:number[])=>major*1e6+minor*1e3+patch
 expect(order(pinned!.slice(1).map(Number))).toBeLessThanOrEqual(order(version.split('.').map(Number)))
 expect(text).not.toContain('release\\tauri-v0.3.0\\ProjectHubTauri.exe')
 expect(text).toContain('--projecthub-root "%~dp0." --profile live')
 expect(text).toContain('if not exist "%PROJECTHUB_EXE%"')
 expect(text).not.toContain('%*')
 expect(text).not.toContain('stage-a-v0.1.0')
 expect(text).not.toContain('tauri-candidate')
})
