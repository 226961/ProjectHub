import {expect,it} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises'
import {join,relative,posix} from 'node:path'

async function fixture(mcp: 'valid' | 'missing' | 'invalid' | 'x86' = 'valid') {
 const parent=join(process.cwd(),'artifacts/tmp/portable-package-tests')
 await mkdir(parent,{recursive:true})
 const root=await mkdtemp(join(parent,'case-'))
 for(const directory of ['src-tauri/src','release/tauri-v1.0.0-candidate','docs','data/tauri/live'])await mkdir(join(root,directory),{recursive:true})
 await writeFile(join(root,'package.json'),JSON.stringify({name:'project-hub',version:'1.0.0',scripts:{private:'do not ship'},dependencies:{private:'do not ship'}}))
 await writeFile(join(root,'启动 ProjectHub.cmd'),'set "PROJECTHUB_EXE=%~dp0release\\tauri-v1.0.0-ui7\\ProjectHubTauri.exe"\n')
 await writeFile(join(root,'src-tauri/tauri.conf.json'),JSON.stringify({version:'1.0.0'}))
 await writeFile(join(root,'src-tauri/Cargo.toml'),'[package]\nversion = "1.0.0"\n')
 await writeFile(join(root,'src-tauri/src/database.rs'),'pub const SCHEMA_VERSION: i64 = 10;\n')
 const pe=Buffer.alloc(128);pe.write('MZ');pe.writeUInt32LE(64,60);pe.writeUInt32LE(0x4550,64);pe.writeUInt16LE(0x8664,68)
 await writeFile(join(root,'release/tauri-v1.0.0-candidate/ProjectHubTauri.exe'),pe)
 const mcpBytes=Buffer.from(pe); if(mcp === 'x86') mcpBytes.writeUInt16LE(0x14c,68)
 if(mcp !== 'missing') await writeFile(join(root,'release/tauri-v1.0.0-candidate/projecthub-mcp.exe'),mcp === 'invalid' ? Buffer.from('invalid') : mcpBytes)
 for(const path of ['LICENSE','docs/客户端使用指南.md','docs/工程运行说明.md'])await writeFile(join(root,path),'Synthetic fixture: release/tauri-v1.0.0-ui7/ProjectHubTauri.exe\n')
 await writeFile(join(root,'docs/客户端使用指南.md'),'release/tauri-v1.0.0-ui7/ProjectHubTauri.exe\n[文档入口](README.md) · [总体设计文档 V1.1](总体设计文档V1.1.md) · [工程运行说明](工程运行说明.md)\n')
 await writeFile(join(root,'data/tauri/live/project-hub.sqlite'),'private data must stay local')
 return root
}
const helperUrl=new URL('../scripts/lib/portable-package.mjs',import.meta.url).href

it.runIf(process.platform==='win32')('portable packaging ships only explicit files, preserves user data and never reuses an output',async()=>{
 const {createPortablePackage}=await import(helperUrl),root=await fixture()
 const first=await createPortablePackage(root),second=await createPortablePackage(root)
 expect(first.directory).not.toBe(second.directory)
 expect(await readFile(join(root,'data/tauri/live/project-hub.sqlite'),'utf8')).toBe('private data must stay local')
 const expected=['LICENSE','docs/客户端使用指南.md','docs/工程运行说明.md','package.json','release/tauri-v1.0.0/ProjectHubTauri.exe','release/tauri-v1.0.0/projecthub-mcp.exe','release-info.json','使用说明.md','启动 ProjectHub.cmd'].sort()
 const paths:string[]=[]
 async function scan(directory:string):Promise<void>{for(const entry of await readdir(directory,{withFileTypes:true})){const path=join(directory,entry.name);if(entry.isDirectory())await scan(path);else paths.push(relative(first.staging,path).replaceAll('\\','/'))}}
 await scan(first.staging);expect(paths.sort()).toEqual(expected)
 expect(JSON.parse(await readFile(join(first.staging,'package.json'),'utf8'))).toEqual({name:'project-hub',version:'1.0.0'})
 const launcher=await readFile(join(first.staging,'启动 ProjectHub.cmd'),'utf8')
 expect(launcher).toContain('release\\tauri-v1.0.0\\ProjectHubTauri.exe')
 expect(launcher).toContain('--projecthub-root "%~dp0." --profile live')
 expect(launcher).not.toContain('%*')
 for(const doc of ['docs/客户端使用指南.md','docs/工程运行说明.md']){
  const text=await readFile(join(first.staging,doc),'utf8')
  expect(text).toContain('release/tauri-v1.0.0/ProjectHubTauri.exe')
  expect(text).not.toContain('release/tauri-v1.0.0-ui7/ProjectHubTauri.exe')
  for(const match of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)){
   const link=match[1]!
   if(/^(https?:|mailto:|#)/.test(link))continue
   expect(expected).toContain(posix.normalize(posix.join(posix.dirname(doc),link.split('#')[0]!)))
  }
 }
 const info=JSON.parse(await readFile(join(first.staging,'release-info.json'),'utf8'))
 expect(info).toMatchObject({appVersion:'1.0.0',schemaVersion:10,signed:false})
 expect(info).not.toHaveProperty('status')
 const guide=await readFile(join(first.staging,'使用说明.md'),'utf8')
 expect(guide).toContain('未签名')
 expect(guide).not.toMatch(/本地未发布|免安装试用包|候选包包含/)
 expect(info.files).toEqual(expect.arrayContaining([expect.objectContaining({path:'release/tauri-v1.0.0/projecthub-mcp.exe',bytes:128})]))
 for(const entry of info.files)expect(createHash('sha256').update(await readFile(join(first.staging,entry.path))).digest('hex')).toBe(entry.sha256)
 expect(createHash('sha256').update(await readFile(first.zip)).digest('hex')).toBe(first.zipSha256)
 expect(await readFile(first.zip+'.sha256','utf8')).toContain(first.zipSha256)
})
it.runIf(process.platform==='win32').each(['missing','invalid','x86'] as const)('portable packaging rejects %s MCP before creating output',async kind=>{
 const {createPortablePackage}=await import(helperUrl),root=await fixture(kind)
 await expect(createPortablePackage(root)).rejects.toThrow()
 expect(await readdir(join(root,'release'))).toEqual(['tauri-v1.0.0-candidate'])
})
it.runIf(process.platform==='win32')('portable packaging rejects mismatched versions without creating a package',async()=>{
 const {createPortablePackage}=await import(helperUrl),root=await fixture()
 await writeFile(join(root,'src-tauri/tauri.conf.json'),JSON.stringify({version:'1.0.1'}))
 await expect(createPortablePackage(root)).rejects.toThrow('versions must match')
 expect(await readdir(join(root,'release'))).toEqual(['tauri-v1.0.0-candidate'])
})
