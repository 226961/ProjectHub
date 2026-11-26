import {expect,it} from 'vitest'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
it('daily launcher pins the current package version release and live profile without fallback or argument overrides',()=>{
 const {version}=JSON.parse(readFileSync(resolve('package.json'),'utf8'))
 const text=readFileSync(resolve('启动 ProjectHub.cmd'),'utf8')
 expect(text).toContain(`release\\tauri-v${version}\\ProjectHubTauri.exe`)
 expect(text).not.toContain('release\\tauri-v0.3.0\\ProjectHubTauri.exe')
 expect(text).toContain('--projecthub-root "%~dp0." --profile live')
 expect(text).toContain('if not exist "%PROJECTHUB_EXE%"')
 expect(text).not.toContain('%*')
 expect(text).not.toContain('stage-a-v0.1.0')
 expect(text).not.toContain('tauri-candidate')
})
