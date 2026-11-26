import {useRef,useState} from 'react'
import type {ExportFormat,ExportPurpose,PlanPreview,PlanTask} from '../../shared/transfer'
import {priorityLabel,projectStatusLabels} from '../../shared/projects'
import {NativeAction} from '../memory/Feedback'
import {usePageNavigationBlock} from '../ui/Shell'
import {ResultError,unwrap} from './FormPanel'
import s from './workspace.module.css'

export function RecordExports({project,record,purpose}:{project:string;record:string;purpose:'CONTEXT'|'CLOSEOUT'}){
 return <div className={s.actions}>{(['MARKDOWN','JSON'] as const).map(format=><NativeAction key={format} label={`导出 ${format==='MARKDOWN'?'Markdown':format}`} retryLabel={`重试导出 ${format==='MARKDOWN'?'Markdown':format}`} action={()=>window.projectHub.transfer.export({project_id:project,record_id:record,purpose,format})} success={saved=>saved?'已导出。':'已取消导出。'}/>)}</div>
}

export function TransferPanel({project,onUpdated}:{project:string;onUpdated?:()=>Promise<void>}){
 const [purpose,setPurpose]=useState<ExportPurpose>('SUMMARY'),[format,setFormat]=useState<ExportFormat>('MARKDOWN')
 const [preview,setPreview]=useState<PlanPreview|null>(null),[confirmed,setConfirmed]=useState(false)
 const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[stale,setStale]=useState(false)
 const [error,setError]=useState(''),[message,setMessage]=useState('')
 const active=useRef(false),request=useRef<string|null>(null)
 usePageNavigationBlock(unknown,busy)
 async function run(action:()=>Promise<void>){
  if(active.current)return
  active.current=true;setBusy(true);setError('');setMessage('')
  try{await action()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{active.current=false;setBusy(false)}
 }
 function reset(){setPreview(null);setConfirmed(false);setUnknown(false);setStale(false);request.current=null}
 function pick(){void run(async()=>{
  reset();const next=unwrap(await window.projectHub.transfer.pick({project_id:project}))
  if(next){if(next.project_id!==project)throw new Error('预览项目不匹配。');setPreview(next)}else setMessage('已取消选择；未导入。')
 })}
 // 写入结果不明确时，先查原请求回执；明确未保存才重放同一个请求。
 function apply(checkReceipt=false){if(!preview||!confirmed)return;void run(async()=>{
  const id=request.current??=crypto.randomUUID()
  async function save(){return window.projectHub.transfer.confirm({project_id:project,request_id:id,token:preview!.token,expected_revision:preview!.revision,confirmed:true})}
  let result=checkReceipt?await window.projectHub.transfer.receipt({project_id:project,request_id:id}):await save()
  if(!result.ok&&checkReceipt&&result.error.code==='NOT_FOUND')result=await save()
  if(!result.ok){
   setUnknown(result.error.code==='STORAGE_ERROR');setStale(result.error.code==='CONFLICT')
   throw new ResultError(result.error.code,result.error.message)
  }
  reset();const value=result.value
  const saved=value.duplicate?'该计划已导入；本次未重复创建。':`已新增 ${value.phase_ids.length} 个阶段、${value.task_ids.length} 项计划中任务。`
  setMessage(saved)
  try{await onUpdated?.()}catch{setError('导入结果已确认，但项目刷新失败，请只刷新项目。')}
 })}
 return <section className={s.section} aria-label="数据交换">
  <h2>数据交换</h2>
  <div className={s.actions}>
   <label className={s.inlineLabel}>导出范围<select value={purpose} onChange={e=>setPurpose(e.target.value as ExportPurpose)}><option value="SUMMARY">续接摘要</option><option value="DATA">完整项目数据（非备份）</option><option value="PLAN">计划模板</option></select></label>
   <label className={s.inlineLabel}>导出格式<select value={format} onChange={e=>setFormat(e.target.value as ExportFormat)}><option value="MARKDOWN">Markdown</option><option value="JSON">JSON</option></select></label>
   <NativeAction key={`${purpose}:${format}`} label="导出所选范围" retryLabel="重试导出" action={()=>window.projectHub.transfer.export({project_id:project,purpose,format})} success={saved=>saved?'已导出。':'已取消导出。'}/>
  </div>
  <div className={s.actions}><button type="button" className={s.secondary} disabled={busy||unknown} onClick={pick}>选择计划模板</button></div>
  {error&&<p role="alert" className={s.error}>{error}</p>}
  {message&&<p role="status">{message}</p>}
  {preview&&<div aria-label="计划导入预览">
   <h3>计划导入预览</h3><p>{preview.filename} · {preview.project_name} · {projectStatusLabels[preview.project_status]} · 修订 {preview.revision}</p>
   <p>{preview.plan.phases.length} 个阶段 · {preview.task_count} 项任务</p>
   {preview.warnings.map(text=><p className={s.warning} key={text}>{text}</p>)}{preview.duplicate&&<p role="status">该规范化计划已经导入；不会再次创建。</p>}
   {preview.plan.phases.map((phase,index)=><details key={index} open><summary>{phase.name} · {phase.tasks.length} 项</summary><p className={s.pre}>{phase.goal}</p><Tasks tasks={phase.tasks}/></details>)}
   {preview.plan.tasks.length>0&&<details open><summary>未分配阶段</summary><Tasks tasks={preview.plan.tasks}/></details>}
   {!preview.duplicate&&<label className={s.check}><input type="checkbox" checked={confirmed} disabled={busy||unknown||stale} onChange={e=>setConfirmed(e.target.checked)}/> 确认只新增上述阶段及计划中任务</label>}
   <div className={s.actions}>
    {!preview.duplicate&&!stale&&<button type="button" disabled={!confirmed||busy} onClick={()=>apply(unknown)}>{unknown?'查询或安全重试原导入':'确认导入计划'}</button>}
    <button type="button" className={s.secondary} disabled={busy||unknown} onClick={reset}>关闭预览</button>
   </div>
  </div>}
 </section>
}

function Tasks({tasks}:{tasks:PlanTask[]}){
 return <ul>{tasks.map((task,index)=><li key={index}><strong>{task.title}</strong> · {priorityLabel(task.priority)}
  {([['说明',task.description],['范围',task.scope],['非目标',task.non_goals],['验收条件',task.acceptance]] as const).map(([label,text])=>text&&<p key={label} className={s.pre}>{label}：{text}</p>)}
 </li>)}</ul>
}
