import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {isAbsolute,join,relative,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

function isolatedPath(directory,file) {
  const resolved=resolve(file.replace(/^\\\\\?\\/,'')),part=relative(resolve(directory),resolved)
  assert.ok(part&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep),'Path escaped this smoke run: '+file)
  return resolved
}

// Inspect only a closed test database or an independent backup/recovery copy.
// Rowids, request receipts, source arrays and immutable bodies are part of equality.
function databaseSnapshot(file) {
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row=>row.integrity_check),['ok'])
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
    const tables={}
    for(const {name} of schema.filter(row=>row.type==='table')) {
      tables[name]=db.prepare('SELECT rowid AS __rowid,* FROM "'+name.replaceAll('"','""')+'" ORDER BY rowid').all()
    }
    return {version:db.prepare('PRAGMA user_version').get().user_version,schema,tables}
  } finally {db.close()}
}
const sha256=value=>createHash('sha256').update(value).digest('hex')
const fingerprint=value=>sha256(JSON.stringify(value))

export async function v03Scenario({execute,request,api,unwrap,until,clickText,selectValue,fillLabel,element,closeSession,launch,nativeDialog,checkClipboard,directory,data,report,getSession}) {
  const call=async(namespace,method,input)=>unwrap(await api(namespace,method,input))
  const evidence=report.v03={stage:'isolation',ui:{},screenshots:[],clipboard:[],omissions:[],candidate:{executable:report.executable,sha256:report.executableSha256,appVersion:report.status.appVersion,schemaVersion:report.status.schemaVersion}}
  assert.equal(report.status.schemaVersion,6)
  const databaseFile=isolatedPath(directory,report.status.databasePath)
  assert.equal(databaseFile,join(resolve(data),'project-hub.sqlite'))
  assert.equal(resolve(data),join(resolve(directory),'data'))
  // A fresh mkdtemp database must have no pre-existing projects.
  assert.deepEqual(await call('projects','list'),[])
  async function watchRenderer() {
    await execute('window.__v03Errors=[];window.addEventListener("error",event=>window.__v03Errors.push(event.message));window.addEventListener("unhandledrejection",event=>window.__v03Errors.push(String(event.reason)))')
  }
  async function relaunch() {await launch();await watchRenderer()}
  await watchRenderer()
  async function capture(name) {
    const file=isolatedPath(directory,join(directory,name+'.png'))
    await writeFile(file,Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
    evidence.screenshots.push(file)
  }
  async function expectError(namespace,method,input,code) {
    const result=await api(namespace,method,input)
    assert.equal(result?.ok,false,JSON.stringify(result));assert.equal(result.error.code,code,JSON.stringify(result))
  }
  async function clipboard(name,key,expected,copy) {
    const file=isolatedPath(directory,join(directory,name+'.txt'))
    await writeFile(file,expected,'utf8')
    await checkClipboard(key,file,copy)
    evidence.clipboard.push({name,expectedFile:file,sha256:sha256(expected),...report.clipboard})
  }

  evidence.stage='fixtures'
  const projectDirectory=isolatedPath(directory,join(directory,'V03 隔离项目目录'))
  await mkdir(projectDirectory)
  const projectFields={name:'V03 真实桌面隔离项目',directory:projectDirectory,goal:'恢复主线和原始上下文，不误判任务完成',tech_stack:'Tauri / Rust / SQLite',version:'0.3.0'}
  const project_id=(await call('projects','saveProject',{request_id:randomUUID(),data:projectFields})).id
  const projectKey={project_id},projectDetail=()=>call('projects','detail',projectKey)
  const phase_id=(await call('projects','savePhase',{...projectKey,request_id:randomUUID(),data:{name:'V03 记忆与恢复',goal:'隔离资料与原生引用'}})).id
  const taskFields={title:'V03 无执行恢复任务 %_',description:'仅整理上下文，尚未执行实现或验收',phase_id,scope:'本次 test-data-dir',acceptance:'原始正文、来源与引用重启后保持一致'}
  const task_id=(await call('projects','saveTask',{...projectKey,request_id:randomUUID(),data:taskFields})).id
  const taskKey={project_id,task_id},flow=()=>call('flow','detail',taskKey)
  const cancelled_id=(await call('projects','saveTask',{...projectKey,request_id:randomUUID(),data:{title:'V03 已取消无执行任务',description:'仍可历史检索',phase_id}})).id
  await call('projects','transitionTask',{...projectKey,task_id:cancelled_id,request_id:randomUUID(),expected_revision:1,status:'CANCELLED',reason:'隔离冒烟历史检索样例'})
  await call('projects','setMainline',{...projectKey,request_id:randomUUID(),expected_revision:(await projectDetail()).project.revision,phase_id,task_id,reason:'仅设置隔离测试项目的恢复主线'})
  const mainline=(await projectDetail()).project
  assert.equal(mainline.current_phase_id,phase_id);assert.equal(mainline.focus_task_id,task_id)
  const ruleDraft=await call('context','draft',projectKey)
  assert.ok(ruleDraft.body.includes('规则建议（'),'Missing explicit rule-based suggestion before user memory exists')
  assert.ok(ruleDraft.body.includes('未记录运行入口'));assert.ok(ruleDraft.body.includes('本轮尚无有效通过记录'))
  assert.equal(ruleDraft.source_revision,mainline.revision)
  assert.deepEqual((await projectDetail()).project,mainline)
  await writeFile(join(directory,'v03-rule-draft.json'),JSON.stringify(ruleDraft,null,2))
  evidence.entities={project_id,phase_id,task_id,cancelled_id}
  report.checks.push('V03: fresh isolated project, phase, unexecuted tasks and authoritative mainline created through Rust IPC')

  // Optional UI extension: detect the built candidate's actual project tabs.
  // Missing tabs are reported; an available page's save/read failures are fatal.
  async function openProjectPage(label) {
    await clickText('nav[aria-label="主导航"] button','项目总览')
    await until(()=>execute('return !document.querySelector("nav[aria-label=主导航] button")?.disabled&&Array.from(document.querySelectorAll("aside button")).some(button=>button.textContent.trim()===arguments[0])',[projectFields.name]))
    await clickText('aside button',projectFields.name)
    await until(()=>execute('return !!document.querySelector("nav[aria-label=项目导航]")'))
    const tabs=await execute('return Array.from(document.querySelectorAll("nav[aria-label=项目导航] button")).map(button=>button.textContent.trim())')
    if(!tabs.includes(label)) {
      evidence.ui[label]={available:false,tabs}
      evidence.omissions.push('Candidate lacks '+label+' tab; extend the UI branch when the renderer is built. API/native coverage remains required.')
      return false
    }
    await clickText('nav[aria-label="项目导航"] button',label)
    evidence.ui[label]={...evidence.ui[label],available:true,tabs}
    return true
  }

  evidence.stage='memory'
  const memoryDetail=()=>call('memory','detail',projectKey)
  assert.deepEqual(await memoryDetail(),{memory:null,issues:[],revisions:[]})
  const memoryV1={constraints:'仅隔离测试目录；保留事实与规则建议的区别',key_directories:'src-tauri/src；src/renderer/memory',run_entry:'npm run smoke:tauri:v03',data_location:resolve(data),next_step:'用户下一步 V03 原始计划'}
  const createMemory={...projectKey,request_id:randomUUID(),data:memoryV1}
  assert.deepEqual(await call('memory','save',createMemory),{id:project_id})
  const originalMemory=await memoryDetail()
  assert.equal(originalMemory.memory.revision,1)
  const originalProject=await projectDetail()
  await call('memory','save',createMemory)
  assert.deepEqual(await memoryDetail(),originalMemory);assert.deepEqual(await projectDetail(),originalProject)
  const memoryV2={...memoryV1,next_step:'用户下一步 V03 已编辑计划'}
  if(await openProjectPage('项目记忆')) {
    await until(()=>execute('return !!document.querySelector("[aria-label=项目记忆资料]")&&Array.from(document.querySelectorAll("button")).some(button=>button.textContent.trim()==="编辑项目记忆"&&!button.disabled)'))
    await clickText('button','编辑项目记忆')
    for(const [field,label] of [['constraints','约束'],['key_directories','关键目录'],['run_entry','运行入口'],['data_location','数据位置'],['next_step','下一步']])await fillLabel(label,memoryV2[field])
    await clickText('button','保存项目记忆')
    await until(async()=>(await memoryDetail()).memory?.next_step===memoryV2.next_step)
    await until(()=>execute('return document.body.innerText.includes("项目记忆已保存。")'))
    evidence.ui['项目记忆'].saved=true
    await capture('v03-memory-ui-saved')
  } else await call('memory','save',{...projectKey,request_id:randomUUID(),expected_revision:1,data:memoryV2})
  const editedMemory=await memoryDetail()
  assert.equal(editedMemory.memory.revision,2)
  for(const [field,value] of Object.entries(memoryV2))assert.equal(editedMemory.memory[field],value)
  assert.deepEqual(editedMemory.revisions.find(row=>row.revision===1),originalMemory.memory)
  const beforeConflict=await projectDetail()
  await expectError('memory','save',{...projectKey,request_id:randomUUID(),expected_revision:1,data:{...memoryV2,next_step:'不得覆盖的旧表单'}},'CONFLICT')
  await expectError('memory','save',{...createMemory,data:{...memoryV1,next_step:'不得重用请求改写'}},'CONFLICT')
  assert.deepEqual(await memoryDetail(),editedMemory);assert.deepEqual(await projectDetail(),beforeConflict)
  report.checks.push('V03: memory create/edit, exact immutable revisions, idempotent retry and stale/request conflict leave saved data unchanged')

  const resolvedTitle='V03 已解决问题不应出现在恢复草稿'
  const resolved_id=(await call('memory','saveIssue',{...projectKey,request_id:randomUUID(),data:{title:resolvedTitle,details:'原始问题'}})).id
  await call('memory','saveIssue',{...projectKey,request_id:randomUUID(),id:resolved_id,expected_revision:1,data:{title:resolvedTitle,details:'已在隔离环境核对',resolved:true}})
  const issueFields={title:'V03 未确认资料来源',details:'还需核对用户手动记录的后续计划',resolved:false}
  const issue_id=(await call('memory','saveIssue',{...projectKey,request_id:randomUUID(),data:issueFields})).id
  const issues=(await memoryDetail()).issues
  assert.equal(issues.find(row=>row.id===resolved_id).resolved,1);assert.equal(issues.find(row=>row.id===resolved_id).revision,2)
  assert.equal(issues.find(row=>row.id===issue_id).resolved,0)
  evidence.entities={...evidence.entities,resolved_id,issue_id}
  report.checks.push('V03: manually maintained issue resolves with a new revision; unresolved issue remains available for context')

  evidence.stage='sessions-and-history'
  const handoffBody=await call('flow','draft',taskKey)
  const handoff_id=(await call('flow','saveSnapshot',{...taskKey,request_id:randomUUID(),expected_revision:(await flow()).task.revision,body:handoffBody})).id
  assert.equal((await flow()).snapshots.find(snapshot=>snapshot.id===handoff_id).body,handoffBody)
  const reference='  V03 原生会话引用 %_\r\nfile:///'+projectDirectory.replaceAll('\\','/')+'/交接记录.md\r\n保留中文、空白和 emoji 🙂\t  '
  const sessionFields={title:'V03 手动会话 %_',agent:'Codex 冒烟',summary:'关联关注任务与已保存交接快照',reference,task_id,snapshot_id:handoff_id}
  const sessionInput={...projectKey,request_id:randomUUID(),data:sessionFields}
  const session_id=(await call('memory','saveSession',sessionInput)).id
  await call('memory','saveSession',sessionInput)
  const sessions=await call('memory','sessions',{...projectKey,keyword:'%_'})
  assert.equal(sessions.length,1);assert.equal(sessions[0].id,session_id)
  assert.equal(sessions[0].reference,reference);assert.equal(sessions[0].task_id,task_id);assert.equal(sessions[0].snapshot_id,handoff_id)
  await expectError('memory','saveSession',{...projectKey,request_id:randomUUID(),data:{...sessionFields,task_id:cancelled_id}},'BUSINESS_RULE')
  assert.deepEqual(await call('memory','sessions',projectKey),sessions)
  await clipboard('v03-session-reference',{...projectKey,session_id},reference,async()=>assert.equal(await call('memory','copySessionReference',{...projectKey,session_id}),null))
  evidence.entities={...evidence.entities,handoff_id,session_id}
  const historyQuery={project_id,phase_id,status:'PLANNED',keyword:'%_',page:1,page_size:25}
  const history=await call('history','tasks',historyQuery)
  assert.equal(history.total,1);assert.equal(history.items[0].id,task_id);assert.equal(history.items[0].current_execution_id,null)
  assert.equal((await call('history','tasks',{project_id,status:'CANCELLED',keyword:'V03'})).items[0].id,cancelled_id)
  assert.equal((await call('history','tasks',{project_id,keyword:'V03 不存在的任务'})).total,0)
  assert.deepEqual((await flow()).executions,[])
  assert.equal((await call('history','executions',{project_id})).total,0)
  const beforeHistoryRead=await projectDetail()
  await clickText('nav[aria-label="主导航"] button','执行历史')
  const hasTaskTab=await execute('return Array.from(document.querySelectorAll("nav[aria-label=历史查询导航] button")).some(button=>button.textContent.trim()==="历史任务")')
  if(hasTaskTab) {
    await clickText('nav[aria-label="历史查询导航"] button','历史任务')
    await until(()=>execute('return !!document.querySelector("[aria-label=历史任务查询结果]")'))
    await selectValue('筛选历史项目',project_id)
    await until(()=>execute('return !document.querySelector("select[aria-label=筛选历史阶段]")?.disabled'))
    await selectValue('筛选历史阶段',phase_id);await selectValue('筛选历史任务状态','PLANNED')
    await fillLabel('关键词','%_')
    await until(()=>execute('return document.querySelectorAll("[aria-label=历史任务查询结果] article").length===1&&!!document.querySelector(arguments[0])',['article[data-task-id="'+task_id+'"]']))
    await capture('v03-history-unexecuted-task')
    await clickText('article[data-task-id="'+task_id+'"] button','查看完整执行链')
    await until(()=>execute('return !!document.querySelector("[aria-label=任务历史]")'))
    await capture('v03-history-readonly-chain')
    evidence.ui.historyTasks={available:true,openedReadOnly:true}
  } else {
    evidence.ui.historyTasks={available:false}
    evidence.omissions.push('Candidate lacks 历史任务 tab; history.tasks search is verified through real IPC only.')
  }
  assert.deepEqual(await projectDetail(),beforeHistoryRead)
  report.checks.push('V03: session keeps exact raw reference and linked handoff; native reference copy matches; history.tasks finds unexecuted/cancelled tasks without changing mainline or state')

  evidence.stage='context'
  const decision_id=(await call('decisions','save',{...projectKey,request_id:randomUUID(),data:{title:'V03 保持轻量',conclusion:'复用现有 SQLite 和原生 helper',rationale:'便于恢复和维护',task_id}})).id
  evidence.entities.decision_id=decision_id
  const beforeDraft=await projectDetail(),contexts=()=>call('context','list',projectKey)
  assert.deepEqual(await contexts(),[])
  const draft=await call('context','draft',projectKey)
  assert.ok(Number.isFinite(Date.parse(draft.generated_at)));assert.equal(draft.source_revision,beforeDraft.project.revision)
  assert.deepEqual(Object.keys(draft).sort(),['body','generated_at','source_refs','source_revision'])
  for(const text of [projectFields.goal,projectFields.tech_stack,'V03 记忆与恢复',taskFields.title,'计划中',memoryV2.constraints,memoryV2.run_entry,memoryV2.next_step,issueFields.title,sessionFields.title,reference,'复用现有 SQLite 和原生 helper','用户记录','规则建议','未确认信息'])assert.ok(draft.body.includes(text),'Missing context fact/suggestion: '+text)
  assert.equal(draft.body.includes(resolvedTitle),false,'Resolved issue leaked into recovery draft')
  assert.equal(draft.body.includes('已验收完成'),false,'Unexecuted task was presented as accepted')
  for(const ref of [`project:${project_id}`,`phase:${phase_id}`,`task:${task_id}`,`memory:${project_id}`,`issue:${issue_id}`,`session:${session_id}`,`snapshot:${handoff_id}`,`decision:${decision_id}`])assert.ok(draft.source_refs.includes(ref),'Missing source: '+ref)
  assert.deepEqual(await projectDetail(),beforeDraft);assert.deepEqual(await contexts(),[])
  await writeFile(join(directory,'v03-confirmed-draft.json'),JSON.stringify(draft,null,2))
  const saveContext={...projectKey,request_id:randomUUID(),expected_revision:draft.source_revision,draft}
  const context_id=(await call('context','save',saveContext)).id
  const contextKey={...projectKey,snapshot_id:context_id}
  const saved=await call('context','detail',contextKey)
  for(const field of ['body','generated_at','source_refs','source_revision'])assert.deepEqual(saved[field],draft[field])
  await call('context','save',saveContext)
  assert.equal((await contexts()).length,1)
  await expectError('context','save',{...saveContext,draft:{...draft,body:'不得重用请求改写已保存正文'}},'CONFLICT')
  await expectError('context','save',{...saveContext,request_id:randomUUID()},'CONFLICT')
  evidence.entities.context_id=context_id
  report.checks.push('V03: draft separates recorded facts, rule suggestions and unknowns with source identities; confirmed context saves exact body/time/source array and rejects stale or altered retries')

  // A separate optional UI save exercises the confirmation checkbox. The required
  // API snapshot above always supplies a stable identity for native/restore checks.
  if(await openProjectPage('上下文恢复')) {
    await until(()=>execute('return !!document.querySelector("[aria-label=上下文恢复] pre")&&Array.from(document.querySelectorAll("button")).some(button=>button.textContent.trim()==="确认并保存上下文快照")'))
    const uiBody=await execute('return document.querySelector("[aria-label=上下文恢复] pre").textContent')
    const count=(await contexts()).length
    assert.equal(await execute('return document.querySelector("[aria-label=确认并保存上下文快照] button[type=submit]").disabled'),true,'Context save must require user confirmation')
    const checkbox=await element('[aria-label="确认并保存上下文快照"] input[type="checkbox"]')
    await request('POST','/session/'+getSession()+'/element/'+checkbox+'/click',{})
    await until(()=>execute('return !document.querySelector("[aria-label=确认并保存上下文快照] button[type=submit]").disabled'))
    await clickText('button','确认并保存上下文快照')
    const uiSaved=await until(async()=>{const rows=await contexts();return rows.length===count+1?rows.find(row=>row.id!==context_id):null})
    assert.equal(uiSaved.body,uiBody)
    await until(()=>execute('return document.querySelector("[aria-label=已保存上下文原文] pre")?.textContent===arguments[0]',[uiBody]))
    evidence.ui['上下文恢复'].savedId=uiSaved.id
    await capture('v03-context-ui-confirmed')
  }

  const memoryV3={...memoryV2,next_step:'V03 保存后修改的计划；旧上下文必须保持原文'}
  await call('memory','save',{...projectKey,request_id:randomUUID(),expected_revision:2,data:memoryV3})
  const changedDraft=await call('context','draft',projectKey)
  assert.ok(changedDraft.body.includes(memoryV3.next_step));assert.equal(changedDraft.body.includes(memoryV2.next_step),false)
  assert.deepEqual(await call('context','detail',contextKey),saved)
  assert.deepEqual((await contexts()).find(row=>row.id===context_id),saved)
  const exported=isolatedPath(directory,join(directory,'V03 原始上下文.md'))
  assert.equal(await nativeDialog('context','export',contextKey,'导出已保存上下文快照','cancel'),false)
  assert.equal(await nativeDialog('context','export',contextKey,'导出已保存上下文快照','choose',exported),true)
  assert.equal(await readFile(exported,'utf8'),saved.body)
  await clipboard('v03-context-original',contextKey,saved.body,async()=>assert.equal(await call('context','copy',contextKey),null))
  assert.deepEqual(await call('context','detail',contextKey),saved)
  report.checks.push('V03: later memory changes affect only new drafts; saved context remains immutable; real native export choose/cancel and clipboard match its exact saved text')

  evidence.stage='backup'
  const checkpoint=async()=>{
    assert.deepEqual(await execute('return window.__v03Errors'),[])
    return {project:await projectDetail(),memory:await memoryDetail(),sessions:await call('memory','sessions',projectKey),contexts:await contexts(),flow:await flow(),tasks:await call('history','tasks',{project_id,page_size:100}),executions:await call('history','executions',{project_id,page_size:100}),projects:await call('projects','list'),note:await call('settings','getStartupNote')}
  }
  const before=await checkpoint()
  assert.equal(before.flow.task.status,'PLANNED');assert.deepEqual(before.flow.executions,[])
  assert.equal(before.project.project.current_phase_id,phase_id);assert.equal(before.project.project.focus_task_id,task_id)
  await closeSession()
  const beforeDatabase=databaseSnapshot(databaseFile)
  await writeFile(join(directory,'v03-before-data.json'),JSON.stringify(beforeDatabase,null,2))
  await relaunch()
  assert.deepEqual(await checkpoint(),before)
  const backupBase=isolatedPath(directory,join(directory,'V03 原生备份'))
  await mkdir(backupBase)
  assert.equal(await nativeDialog('data','backup',undefined,'选择备份保存位置','cancel'),null)
  assert.equal(await nativeDialog('data','chooseRestore',undefined,'选择包含 manifest.json','cancel'),null)
  const backup=await nativeDialog('data','backup',undefined,'选择备份保存位置','choose',backupBase)
  report.nativeBackup=backup
  const backupDirectory=isolatedPath(directory,backup.directory),backupFile=join(backupDirectory,'database.sqlite')
  assert.equal(backup.manifest.format,1);assert.equal(backup.manifest.schema_version,6);assert.equal(backup.manifest.app_version,report.status.appVersion)
  assert.equal(sha256(await readFile(backupFile)),backup.manifest.database_sha256)
  assert.deepEqual(JSON.parse(await readFile(join(backupDirectory,'manifest.json'),'utf8')),backup.manifest)
  assert.deepEqual(databaseSnapshot(backupFile),beforeDatabase)
  const expectedReferences=[projectDirectory,reference,...before.contexts.flatMap(snapshot=>snapshot.source_refs)]
  assert.deepEqual([...new Set(backup.manifest.references)].sort(),[...new Set(expectedReferences)].sort())
  for(const table of ['project_memories','project_memory_revisions','memory_issues','session_indexes','context_snapshots'])assert.ok(beforeDatabase.tables[table]?.length,'Missing V03 backup table: '+table)
  evidence.backup={directory:backupDirectory,sha256:backup.manifest.database_sha256,references:backup.manifest.references}
  report.checks.push('V03: native backup cancellation/selection, actual manifest hash/version, all v6 rows and exact session/context source reference inventory verified')

  evidence.stage='restore'
  await call('memory','save',{...projectKey,request_id:randomUUID(),expected_revision:before.memory.memory.revision,data:{...memoryV3,next_step:'V03 备份后新增改动，恢复必须撤销'}})
  await call('memory','saveIssue',{...projectKey,request_id:randomUUID(),id:issue_id,expected_revision:1,data:{...issueFields,resolved:true}})
  await call('memory','saveSession',{...projectKey,request_id:randomUUID(),id:session_id,expected_revision:1,data:{...sessionFields,reference:'V03 备份后替换引用'}})
  await call('projects','saveTask',{...projectKey,request_id:randomUUID(),id:task_id,expected_revision:(await flow()).task.revision,data:{...taskFields,title:'V03 备份后修改任务'}})
  const newDraft=await call('context','draft',projectKey)
  const extraContext=(await call('context','save',{...projectKey,request_id:randomUUID(),expected_revision:newDraft.source_revision,draft:newDraft})).id
  const extraProject=(await call('projects','saveProject',{request_id:randomUUID(),data:{name:'V03 备份后新增项目，应从恢复库移除'}})).id
  await call('settings','setStartupNote',{note:'V03 恢复前的独立测试新值'})
  const changed=await checkpoint()
  assert.notDeepEqual(changed,before)
  await closeSession()
  const changedDatabase=databaseSnapshot(databaseFile)
  await writeFile(join(directory,'v03-pre-restore-data.json'),JSON.stringify(changedDatabase,null,2))
  await relaunch()
  assert.deepEqual(await checkpoint(),changed)
  const preview=await nativeDialog('data','chooseRestore',undefined,'选择包含 manifest.json','choose',backupDirectory)
  assert.deepEqual(preview.manifest,backup.manifest)
  assert.equal(await nativeDialog('data','restore',{token:preview.token,confirmed:true},'确认恢复备份','cancel'),null)
  assert.deepEqual(await checkpoint(),changed)
  // Select again: cancellation must not rely on an implementation retaining tokens.
  const confirmedPreview=await nativeDialog('data','chooseRestore',undefined,'选择包含 manifest.json','choose',backupDirectory)
  const restored=await nativeDialog('data','restore',{token:confirmedPreview.token,confirmed:true},'确认恢复备份','confirm')
  report.nativeRestore=restored
  const recoveryDirectory=isolatedPath(directory,restored.recovery_directory)
  assert.deepEqual(await checkpoint(),before)
  assert.equal((await contexts()).some(snapshot=>snapshot.id===extraContext),false)
  assert.equal((await call('projects','list')).some(project=>project.id===extraProject),false)
  await closeSession()
  const afterDatabase=databaseSnapshot(databaseFile)
  assert.deepEqual(afterDatabase,beforeDatabase)
  assert.deepEqual(databaseSnapshot(join(recoveryDirectory,'recovery.sqlite')),changedDatabase)
  await writeFile(join(directory,'v03-after-data.json'),JSON.stringify(afterDatabase,null,2))
  evidence.restore={recoveryDirectory,beforeSha256:fingerprint(beforeDatabase),afterSha256:fingerprint(afterDatabase),recoverySha256:fingerprint(changedDatabase),tableCounts:Object.fromEntries(Object.entries(beforeDatabase.tables).map(([table,rows])=>[table,rows.length]))}
  report.checks.push('V03: native restore cancellation preserves new data; confirmed restore replaces all v6 rows/refs and removes additions; recovery point preserves every pre-restore row')

  evidence.stage='restart-readback'
  await relaunch()
  assert.deepEqual(await checkpoint(),before)
  assert.deepEqual(await call('context','detail',contextKey),saved)
  await clipboard('v03-restored-session-reference',{...projectKey,session_id},reference,async()=>assert.equal(await call('memory','copySessionReference',{...projectKey,session_id}),null))
  await clipboard('v03-restored-context',contextKey,saved.body,async()=>assert.equal(await call('context','copy',contextKey),null))
  if(evidence.ui['上下文恢复']?.available&&await openProjectPage('上下文恢复')) {
    await until(()=>execute('return Array.from(document.querySelectorAll("[aria-label=上下文快照历史] article")).some(article=>article.textContent.includes(arguments[0]))',[context_id.slice(0,8)]))
    const control=await execute('return Array.from(document.querySelectorAll("[aria-label=上下文快照历史] article")).find(article=>article.textContent.includes(arguments[0]))?.querySelector("button")',[context_id.slice(0,8)])
    assert.ok(control,'Restored context history control missing')
    await request('POST','/session/'+getSession()+'/element/'+control['element-6066-11e4-a52e-4f735466cecf']+'/click',{})
    await until(()=>execute('return document.querySelector("[aria-label=已保存上下文原文] pre")?.textContent===arguments[0]',[saved.body]))
    evidence.ui['上下文恢复'].restoredOriginalViewed=true
    await capture('v03-restored-context-original')
  } else {
    await clickText('nav[aria-label="主导航"] button','系统信息')
    await until(()=>execute('return !!document.querySelector("#startup-note")'))
    await capture('v03-restored-system')
  }
  assert.deepEqual(await execute('return window.__v03Errors'),[])
  assert.deepEqual(await checkpoint(),before)
  await closeSession()
  assert.deepEqual(databaseSnapshot(databaseFile),beforeDatabase)
  assert.deepEqual(evidence.omissions,[], 'V0.3 requires every planned UI surface')
  assert.equal(evidence.ui.historyTasks?.openedReadOnly,true)
  assert.equal(evidence.ui['上下文恢复']?.restoredOriginalViewed,true)
  evidence.stage='complete'
  evidence.dataUnchangedAfterRestore=true
  report.checks.push('V03: after native restore/restart, mainline, memory revisions, issue state, linked handoff/session, task search and immutable context all match; native copies still match; final database is unchanged')
}
