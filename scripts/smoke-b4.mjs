import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

// Inspect only the smoke run's database after closing its desktop session.
// Include rowids, receipts and immutable text, not only visible record counts.
function snapshot(file) {
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row=>row.integrity_check),['ok'])
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0)
    const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
    const tables={}
    for(const {name} of schema.filter(row=>row.type==='table')) {
      tables[name]=db.prepare('SELECT rowid AS __rowid,* FROM "'+name.replaceAll('"','""')+'" ORDER BY rowid').all()
    }
    return {version:db.prepare('PRAGMA user_version').get().user_version,schema,tables}
  } finally {db.close()}
}
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

export async function b4Scenario({execute,request,api,unwrap,until,clickText,selectValue,fillLabel,checkLabel,element,closeSession,launch,checkClipboard,directory,report,getSession,business,nativeScenario}) {
  const call=async(ns,method,input)=>unwrap(await api(ns,method,input))
  const project_id=business.project_id
  const task_id=(await call('projects','saveTask',{project_id,request_id:randomUUID(),data:{title:'B4 候选分步结果登记',scope:'隔离数据',acceptance:'分步登记及历史复核'}})).id
  const key={project_id,task_id},flow=()=>call('flow','detail',key)
  await call('projects','transitionTask',{...key,request_id:randomUUID(),expected_revision:1,status:'IN_PROGRESS'})
  await request('POST','/session/'+getSession()+'/element/'+await element('button[aria-label=刷新]')+'/click',{})
  await until(()=>execute('return !!document.querySelector("[aria-label=项目导航]")'))
  await clickText('nav[aria-label="项目导航"] button','阶段与任务')
  await until(()=>execute('return !!document.querySelector(arguments[0])',['#task-'+task_id]))
  await clickText('#task-'+task_id+' button','查看任务详情')
  await until(()=>execute('return !!document.querySelector("[aria-label=任务要求]")'))
  await clickText('nav[aria-label="任务详情导航"] button','执行与验收')
  const pendingBefore=(await call('history','pendingAcceptance',{})).total
  await fillLabel('执行者或工具（必填）','B4 候选桌面验证')
  await selectValue('执行结果（必选）','SUCCESS')
  await fillLabel('结果摘要（必填）','候选包真实 UI 登记')
  await fillLabel('代码或文档状态（必填）','v0.2.0-candidate')
  await clickText('button','保存结果记录')
  await until(async()=>(await flow()).task.status==='IMPLEMENTED')
  await until(()=>execute('return document.body.innerText.includes("结果与状态已保存")'))
  assert.equal((await call('history','pendingAcceptance',{})).total,pendingBefore)
  await selectValue('登记目的','verification')
  await fillLabel('验证范围（必填）','隔离测试任务全部范围')
  await selectValue('验证结论（必选）','PASS')
  await checkLabel('此验证覆盖本次任务的全部验收范围')
  await fillLabel('实际观察与验证说明（必填）','真实 UI 和 Rust 写入已核对')
  await clickText('button','保存结果记录')
  await until(async()=>(await flow()).task.status==='VERIFIED')
  await until(()=>execute('return document.querySelector("select[aria-label=登记目的]").value==="execution"'))
  assert.equal((await call('history','pendingAcceptance',{})).total,pendingBefore+1)
  await selectValue('登记目的','acceptance')
  await selectValue('人工验收决定（必选）','PASS')
  await fillLabel('验收依据或不通过原因（必填）','合成测试记录，不代表用户验收 V0.2')
  await clickText('button','保存结果记录')
  await until(async()=>(await flow()).task.status==='ACCEPTED')
  await until(()=>execute('return document.querySelector("select[aria-label=登记目的]").value==="execution"'))
  assert.equal((await call('history','pendingAcceptance',{})).total,pendingBefore)
  const accepted=await flow()
  assert.equal(accepted.executions.length,1)
  assert.equal(accepted.verifications.length,1)
  assert.equal(accepted.acceptances.length,1)
  report.checks.push('B4: candidate UI registers execution, verification and synthetic acceptance separately; pending counts track only verified/unaccepted tasks')

  const history=await call('history','executions',{page_size:100})
  const pending=await call('history','pendingAcceptance',{})
  const projects=await call('projects','list')
  const note=await call('settings','getStartupNote')
  const file=report.status.databasePath
  await closeSession()
  const before=snapshot(file)
  await writeFile(join(directory,'b4-before-data.json'),JSON.stringify(before,null,2))
  await launch()
  // Native cancellation, confirmed restore and pre-restore recovery all use this same isolated DB.
  await nativeScenario(note)
  assert.equal(report.nativeBackup.manifest.app_version,report.expectedVersion)
  assert.equal(report.nativeBackup.manifest.schema_version,5)
  const backupFile=join(report.nativeBackup.directory,'database.sqlite')
  assert.equal(createHash('sha256').update(await readFile(backupFile)).digest('hex'),report.nativeBackup.manifest.database_sha256)
  assert.deepEqual(snapshot(backupFile),before)
  await closeSession()
  const after=snapshot(file)
  assert.deepEqual(after,before)
  await writeFile(join(directory,'b4-after-data.json'),JSON.stringify(after,null,2))
  const recovery=snapshot(join(report.nativeRestore.recovery_directory,'recovery.sqlite'))
  assert.deepEqual(recovery.schema,before.schema)
  for(const [name,rows] of Object.entries(before.tables)) if(name!=='app_settings') assert.deepEqual(recovery.tables[name],rows)
  assert.ok(recovery.tables.app_settings.some(row=>row.value==='恢复前的新值'))
  report.checks.push('B4: native backup hash/version verified; restore preserves every table, rowid, receipt, immutable body and schema; recovery point keeps the pre-restore value')

  await launch()
  assert.deepEqual(await flow(),accepted)
  assert.deepEqual(await call('history','executions',{page_size:100}),history)
  assert.deepEqual(await call('history','pendingAcceptance',{}),pending)
  assert.deepEqual(await call('projects','list'),projects)
  const referenceKey={project_id:report.b3.project_id,task_id:report.b3.task_id,execution_id:report.b3.old,verification_id:report.b3.fixed}
  await checkClipboard(referenceKey,join(directory,'b3-reference.txt'),async()=>assert.equal(unwrap(await api('flow','copyReferences',referenceKey)),null))
  await clickText('nav[aria-label="主导航"] button','执行历史')
  await until(()=>execute('return !!document.querySelector("[aria-label=执行查询结果]")'))
  await selectValue('筛选历史项目',report.b3.project_id)
  await until(()=>execute('return !!document.querySelector(arguments[0])',['article[data-execution-id="'+report.b3.old+'"] button']))
  await clickText('article[data-execution-id="'+report.b3.old+'"] button','查看执行详情')
  await until(()=>execute('return document.querySelector(arguments[0])?.open',['#execution-'+report.b3.old]))
  await writeFile(join(directory,'b4-restored-evidence.png'),Buffer.from(await request('GET','/session/'+getSession()+'/screenshot'),'base64'))
  await closeSession()
  assert.deepEqual(snapshot(file),before)
  report.b4={dataUnchanged:true,beforeSha256:fingerprint(before),afterSha256:fingerprint(after),tableCounts:Object.fromEntries(Object.entries(before.tables).map(([name,rows])=>[name,rows.length])),historyTotal:history.total,pendingTotal:pending.total,task:key}
  report.checks.push('B4: after restore and restart, history/pending/overview match, exact old evidence opens, native references copy, and all data remains unchanged')
}
