import {useCallback,useEffect,useImperativeHandle,useState,type Ref} from 'react'
import {executionOutcomeLabels} from '../../shared/lifecycle'
import type {CoverageSummary,Execution,FlowDetail,Snapshot} from '../../shared/lifecycle'
import type {HistoryEntry} from '../../shared/projects'
import {taskStatusLabels} from '../../shared/projects'
import type {TaskSection} from '../projects/ProjectView'
import {FormPanel,TextField,unwrap} from '../projects/FormPanel'
import {useUnsavedChanges} from '../ui/UnsavedChanges'
import {usePageNavigationBlock} from '../ui/Shell'
import {ResultForm,type RecordPurpose} from './ResultForm'
import {ExecutionEvidence} from './ExecutionEvidence'
import {ExecutionGit,GitBaseline,VerificationGit} from './GitEvidence'
import {HistoryRecord} from '../projects/HistoryRecord'
import {ExecutionHistoryLayout} from './ExecutionHistoryLayout'
import s from '../projects/workspace.module.css'
import {WithFormDraft} from '../ui/FormDraft'
export interface FlowPanelHandle {requestClose:()=>void}
export function FlowPanel({projectId,taskId,onClose,onChanged,onEditTask,onChangeStatus,initialSection='requirements',initialPurpose,history=[],targetExecutionId,readOnly=false,closeLabel='返回列表',panelRef}:{projectId:string;taskId:string;onClose:()=>void;onChanged?:()=>Promise<void>;onEditTask?:()=>void;onChangeStatus?:()=>void;initialSection?:TaskSection;initialPurpose?:RecordPurpose;history?:HistoryEntry[];targetExecutionId?:string;readOnly?:boolean;closeLabel?:string;panelRef?:Ref<FlowPanelHandle>}){
 const [flow,setFlow]=useState<FlowDetail|null>(null),[section,setSection]=useState<TaskSection>(initialSection)
 // null 表示尚未打开正文；编辑中的空字符串仍保留输入框，内部页签只隐藏表单、不丢弃输入。
 const [draft,setDraft]=useState<string|null>(null),[saved,setSaved]=useState<Snapshot|null>(null),[message,setMessage]=useState(''),[error,setError]=useState('')
 const [actionBusy,setActionBusy]=useState(false),[recordBusy,setRecordBusy]=useState(false),[snapshotBusy,setSnapshotBusy]=useState(false),[recordDirty,setRecordDirty]=useState(false),[recordKey,setRecordKey]=useState(0),[draftVersion,setDraftVersion]=useState(0),[snapshotDirty,setSnapshotDirty]=useState(false)
 const [hasRecovery,setHasRecovery]=useState(false)
 const key={project_id:projectId,task_id:taskId},busy=actionBusy||recordBusy||snapshotBusy
 const leave=useUnsavedChanges(snapshotDirty||recordDirty,busy),replaceDraft=useUnsavedChanges(snapshotDirty,busy)
 usePageNavigationBlock(snapshotDirty||recordDirty,busy)
 // 供外层检验舱在 Escape 等快捷键触发时复用同一套未保存与保存中关闭保护。
 useImperativeHandle(panelRef,()=>({requestClose:()=>{leave.request(onClose)}}),[leave,onClose])
 const recordState=useCallback((dirty:boolean,saving:boolean)=>{setRecordDirty(dirty);setRecordBusy(saving)},[])
 const snapshotState=useCallback((dirty:boolean,saving:boolean)=>{setSnapshotDirty(dirty);setSnapshotBusy(saving)},[])
 useEffect(()=>{let active=true;void window.projectHub.flow.detail({project_id:projectId,task_id:taskId}).then(result=>{if(active){try{setFlow(unwrap(result))}catch(e){setError(String(e))}}}).catch(e=>{if(active)setError(String(e))});return()=>{active=false}},[projectId,taskId])
 async function refresh(){const updated=unwrap(await window.projectHub.flow.detail(key));setFlow(updated);return updated}
 async function action(fn:()=>Promise<void>){if(busy)return;setActionBusy(true);setError('');setMessage('');try{await fn()}catch(e){setError(String(e))}finally{setActionBusy(false)}}
 useEffect(()=>{if(!flow||section!=='history'||!targetExecutionId)return;const frame=requestAnimationFrame(()=>{const element=document.getElementById('execution-'+targetExecutionId);element?.focus({preventScroll:true});element?.scrollIntoView({block:'center'})});return()=>cancelAnimationFrame(frame)},[flow,section,targetExecutionId])
 // 每次生成都换一份表单挂载；已有待恢复草稿时禁止覆盖，恢复后再编辑保存。
 function generate(){if(!hasRecovery)replaceDraft.request(()=>void action(async()=>{setDraft(unwrap(await window.projectHub.flow.draft(key)));setSaved(null);setDraftVersion(value=>value+1)}))}
 if(!flow)return <section className={s.section}><p role={error?'alert':'status'}>{error||'正在读取任务详情…'}</p>{error&&<button disabled={busy} onClick={()=>void action(async()=>{await refresh()})}>重试任务读取</button>}<button className={s.secondary} disabled={busy} onClick={()=>leave.request(onClose)}>{closeLabel}</button></section>
 const tabs=[{id:'requirements',label:'要求与依据'},{id:'results',label:'执行与验收'},{id:'history',label:'历史'}] as const
 return <div>
  <div className={s.titleRow}><div><h1>任务详情：{flow.task.title}</h1><p className={s.muted}>{taskStatusLabels[flow.task.status]} · 工作轮次 {flow.task.work_epoch} · 实现、验证与验收分别记录</p></div><div className={s.actions}>{!readOnly&&onEditTask&&<button type="button" className={s.secondary} disabled={busy} onClick={()=>leave.request(onEditTask)}>编辑任务</button>}{!readOnly&&onChangeStatus&&<button type="button" className={s.secondary} disabled={busy} onClick={()=>leave.request(onChangeStatus)}>调整任务状态</button>}<button className={s.secondary} disabled={busy} onClick={()=>leave.request(onClose)}>{closeLabel}</button></div></div>
 {leave.prompt}{replaceDraft.prompt}{error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status" className={s.toast}>{message}</p>}
  <nav className={s.projectTabs} aria-label="任务详情导航">{tabs.filter(tab=>!readOnly||tab.id!=='results').map(tab=><button key={tab.id} disabled={busy} aria-current={section===tab.id?'page':undefined} className={section===tab.id?s.tabActive:''} onClick={()=>setSection(tab.id)}>{tab.label}</button>)}</nav>
  <div hidden={section!=='requirements'}>
   <section className={s.section} aria-label="任务要求"><h2>任务要求</h2><dl className={s.detailFacts}>{[['任务描述',flow.task.description],['允许范围',flow.task.scope],['禁止修改范围',flow.task.non_goals],['验收条件',flow.task.acceptance],['阻塞原因',flow.task.block_reason]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className={s.pre}>{value||'未填写'}</dd></div>)}</dl></section>
   <section className={s.section} aria-label="交接快照"><div className={s.titleRow}><div><h2>交接快照（登记依据）</h2><p className={s.muted}>先生成或恢复、审阅并保存，再复制或导出；历史快照不会被覆盖。登记执行时在「执行与验收」选择关联。</p></div>{!readOnly&&<button className={s.secondary} disabled={busy||hasRecovery} onClick={generate}>生成最新交接草稿</button>}</div>
   {!readOnly&&<WithFormDraft key={draftVersion} scope={[projectId,'snapshot',taskId]} values={draft??''} reference={flow.task} restore={value=>{setDraft(value);setSaved(null)}} onRecoveryChange={setHasRecovery}>{localDraft=><FormPanel draft={localDraft} heading="h2" title={draft!==null?'保存交接快照':'恢复交接草稿'} guardCancel={false} disabled={!draft} onStateChange={snapshotState} onCancel={()=>replaceDraft.request(()=>{setDraft(null);setSaved(null);setDraftVersion(value=>value+1)})} onSaved={async id=>{const updated=await refresh();const savedSnapshot=updated.snapshots.find(item=>item.id===id);if(!savedSnapshot)throw new Error('保存成功后任务回读未包含该快照。');await onChanged?.();setSaved(savedSnapshot);setMessage('快照已保存；可复制或导出。')}} payload={{...key,body:draft??'',expected_revision:flow.task.revision}} save={request_id=>window.projectHub.flow.saveSnapshot({...key,request_id,expected_revision:flow.task.revision,body:draft??''})} readReceipt={request_id=>window.projectHub.receipts.read({operation:'snapshot.save',request_id,project_id:key.project_id,task_id:key.task_id})} label="保存快照">{draft!==null?<TextField label="交接正文" value={draft} onChange={value=>{setDraft(value);setSaved(null)}} multiline maxLength={150000}/>:<p className={s.inlineEmpty}>生成本次交接草稿、恢复本机草稿，或展开下方历史快照。</p>}</FormPanel>}</WithFormDraft>}
   {saved&&<div className={s.actions}><span className={s.successTag}>已保存</span><button disabled={busy} onClick={()=>void action(async()=>{unwrap(await window.projectHub.flow.copySnapshot({...key,snapshot_id:saved.id}));setMessage('已复制保存的快照。')})}>复制已保存快照</button></div>}
   <h3>快照历史 · {flow.snapshots.length}</h3>{!flow.snapshots.length&&<p className={s.muted}>暂无快照。</p>}{flow.snapshots.map(snap=><details key={snap.id}><summary>历史快照 {new Date(snap.created_at).toLocaleString('zh-CN')} · {snap.id.slice(0,8)}</summary><pre>{snap.body}</pre><div className={s.actions}><button className={s.secondary} disabled={busy} onClick={()=>void action(async()=>{unwrap(await window.projectHub.flow.copySnapshot({...key,snapshot_id:snap.id}));setMessage('历史快照已复制。')})}>复制此快照</button><button className={s.secondary} disabled={busy} onClick={()=>void action(async()=>{if(unwrap(await window.projectHub.flow.exportSnapshot({...key,snapshot_id:snap.id})))setMessage('快照已导出。')})}>导出此快照</button></div></details>)}
   </section>
  </div>
  {!readOnly&&<div hidden={section!=='results'}>{flow.coverage&&<Coverage flow={flow.coverage}/>}{flow.git_evidence&&<GitBaseline flow={flow} disabled={busy} onChanged={async()=>{await refresh();await onChanged?.()}}/>}<ResultForm key={recordKey} flow={flow} initialPurpose={recordKey===0?initialPurpose:undefined} onClose={()=>leave.request(onClose)} onChangeStatus={onChangeStatus?()=>leave.request(onChangeStatus):undefined} onStateChange={recordState} onSaved={async()=>{await refresh();await onChanged?.();setRecordDirty(false);setRecordKey(value=>value+1);setMessage('结果与状态已保存；实际记录不等于自动验收。')}}/></div>}
  {section==='history'&&<FlowHistory flow={flow} history={history.filter(item=>item.entity_id===taskId)} targetExecutionId={targetExecutionId} readOnly={readOnly} onChanged={async()=>{await refresh();await onChanged?.()}}/>}
 </div>
}
function ExecutionRecord({flow,execution,history,readOnly,onChanged}:{flow:FlowDetail;execution:Execution;history:HistoryEntry[];readOnly:boolean;onChanged:()=>Promise<void>} ){
 const snapshot=flow.snapshots.find(snap=>snap.id===execution.snapshot_id&&snap.project_id===execution.project_id&&snap.task_id===execution.task_id)
 return <div className={s.stack}><h3>执行结果：{execution.outcome}</h3><p className={s.pre}>{execution.summary}</p><p className={s.pre}>所针对状态：{execution.state} · 登记时间：{execution.created_at}</p>{execution.snapshot_id?snapshot?<details open><summary>当时的交接正文</summary><pre>{snapshot.body}</pre></details>:<p role="alert">关联快照不存在或不属于该任务；不替换成最新快照。</p>:<p>未关联交接快照。</p>}{flow.git_evidence&&<ExecutionGit flow={flow} execution={execution} readOnly={readOnly} onChanged={onChanged}/>}<ExecutionEvidence execution={execution} verifications={flow.verifications} acceptances={flow.acceptances} renderExtra={flow.git_evidence?(record,proofs)=><VerificationGit flow={flow} execution={execution} record={record} proofs={proofs} readOnly={readOnly} onChanged={onChanged}/>:undefined}/><h3>任务变更记录</h3>{history.map(item=><HistoryRecord key={item.id} entry={item}/>)}</div>
}
// 只展示后端判定，不从验收条件或多条局部验证推断通过。
function Coverage({flow}:{flow:CoverageSummary}){
 return <section className={s.section} aria-label="当前验证覆盖"><h2>当前验证覆盖</h2>
  <p>第 {flow.work_epoch} 轮 · {flow.execution_id?`当前执行 ${flow.execution_id}`:'无当前成功执行'}</p>
  <p className={s.pre}>任务范围：{flow.task_scope||'未填写'}</p>
  <p>全范围通过 {flow.full_pass_ids.length} 条 · 未解决失败 {flow.unresolved_failure_ids.length} 条</p>
  {flow.declared_scopes.length>0&&<details><summary>已声明验证范围</summary><ul>{flow.declared_scopes.map(v=><li key={v.id}>{v.scope||'未填写'} · {v.passed?'通过':'失败'} · {v.covers_scope?'声明覆盖全范围':'局部范围'}</li>)}</ul></details>}
  {flow.ready?<p>验收前置条件已满足；仍需人工确认。</p>:<ul>{flow.missing.map(item=><li key={item}>{item}</li>)}</ul>}
 </section>
}
export function FlowHistory({flow,history,targetExecutionId,readOnly=true,onChanged=async()=>{}}:{flow:FlowDetail;history:HistoryEntry[];targetExecutionId?:string;readOnly?:boolean;onChanged?:()=>Promise<void>}){
 if(readOnly)return <ExecutionHistoryLayout task={flow.task} executions={flow.executions} targetExecutionId={targetExecutionId} renderExecution={execution=><ExecutionRecord flow={flow} execution={execution} history={history} readOnly={readOnly} onChanged={onChanged}/>}/>
 const executions=flow.executions.filter(e=>e.project_id===flow.task.project_id&&e.task_id===flow.task.id)
 const target=executions.find(e=>e.id===targetExecutionId)
 if(targetExecutionId&&!target)return <section className={s.section} role="alert"><h2>目标执行不存在或不属于该任务</h2><p>不会改为显示最新执行。请返回查询列表后重试。</p></section>
 return <section className={s.section} aria-label="任务历史"><h2>执行、验证与验收历史</h2><p>当前任务状态：{taskStatusLabels[flow.task.status]} · 工作轮次 {flow.task.work_epoch}</p><p className={s.muted}>实现、验证与人工验收分别记录。旧轮次与失败记录保留，不作为当前有效执行。</p>{target&&<p role="status">已定位指定执行 · {target.id} · 第 {target.work_epoch} 轮</p>}{!executions.length&&<p>尚无执行记录。</p>}
  {executions.map(e=>{
   const snapshot=flow.snapshots.find(snap=>snap.id===e.snapshot_id&&snap.project_id===e.project_id&&snap.task_id===e.task_id)
   return <details className={s.executionRecord} key={e.id} id={'execution-'+e.id} open={e.id===targetExecutionId||undefined} tabIndex={-1} data-execution-id={e.id}>
    <summary>{e.actor} · {executionOutcomeLabels[e.outcome]} · 第 {e.work_epoch} 轮 · {e.work_epoch===flow.task.work_epoch?'当前轮次':'旧轮次'}{e.work_epoch===flow.task.work_epoch&&e.id===flow.task.current_execution_id?' · 当前目标执行':''}</summary><h3>执行结果：{executionOutcomeLabels[e.outcome]}{e.outcome==='SUCCESS'?'（已实现）':''}</h3><p className={s.pre}>{e.summary}</p><p className={s.pre}>所针对状态：{e.state} · 登记时间：{e.created_at}</p>
    {e.snapshot_id?snapshot?<details open={e.id===targetExecutionId||undefined}><summary>当时的交接正文</summary><pre>{snapshot.body}</pre></details>:<p role="alert">关联快照不存在或不属于该任务；不替换成最新快照。</p>:<p>未关联交接快照。</p>}
    {flow.git_evidence&&<ExecutionGit flow={flow} execution={e} readOnly={readOnly} onChanged={onChanged}/>}
    <ExecutionEvidence execution={e} verifications={flow.verifications} acceptances={flow.acceptances} renderExtra={flow.git_evidence?(record,proofs)=><VerificationGit flow={flow} execution={e} record={record} proofs={proofs} readOnly={readOnly} onChanged={onChanged}/>:undefined}/>
   </details>
  })}<h2>任务变更记录</h2><p className={s.muted}>最近 100 条项目记录中与该任务关联的变更，旧记录仍在本地库中。</p>{history.map(item=><HistoryRecord key={item.id} entry={item}/>)}
 </section>
}
