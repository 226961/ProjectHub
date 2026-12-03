import {useCallback,useState} from 'react'
import type {SessionIndex} from '../../shared/memory'
import type {Snapshot} from '../../shared/lifecycle'
import type {Task} from '../../shared/projects'
import {FormPanel,TextField} from '../projects/FormPanel'
import {NativeAction,ReadFeedback} from './Feedback'
import {formatDate,memoryResult,ownedSnapshots,useLatestResource,type FormCallbacks} from './state'
import s from '../projects/workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

export function SessionList({sessions,tasks,onEdit}:{sessions:SessionIndex[];tasks:Task[];onEdit:(item:SessionIndex)=>void}){
 return <>{!sessions.length&&<p className={s.muted}>暂无符合条件的会话索引。</p>}{sessions.map(item=><article className={s.task} key={item.id} aria-label={'会话：'+item.title}>
  <div className={s.titleRow}><h3>{item.title}</h3><span className={s.tag}>第 {item.revision} 版</span></div><p className={s.muted}>Agent：{item.agent||'未记录'} · 更新于 {formatDate(item.updated_at)}</p><p className={s.pre}>{item.summary||'未记录摘要'}</p>
  <dl className={s.detailFacts}><div><dt>关联任务</dt><dd>{item.task_id?tasks.find(task=>task.id===item.task_id&&task.project_id===item.project_id)?.title??`已存任务：${item.task_id}`:'不关联任务'}</dd></div><div><dt>关联交接快照</dt><dd>{item.snapshot_id??'不关联快照'}</dd></div><div><dt>原始引用（已保存）</dt><dd>{item.reference?<pre>{item.reference}</pre>:'无已存引用'}</dd></div></dl>
  <div className={s.actions}><button type="button" className={s.secondary} onClick={()=>onEdit(item)}>修改会话索引</button><NativeAction label="复制已存引用" retryLabel="重试复制引用" disabled={!item.reference.trim()} action={()=>window.projectHub.memory.copySessionReference({project_id:item.project_id,session_id:item.id})} success={()=>'已存引用已复制。'}/></div>
 </article>)}</>
}

export function SessionAssociations({projectId,tasks,taskId,snapshotId,snapshots,loading,error,onTask,onSnapshot,onRetry}:{projectId:string;tasks:Task[];taskId:string|null;snapshotId:string|null;snapshots:Snapshot[];loading:boolean;error:string;onTask:(id:string|null)=>void;onSnapshot:(id:string|null)=>void;onRetry:()=>void}){
 const ownedTasks=tasks.filter(task=>task.project_id===projectId)
 const owned=snapshots.filter(snapshot=>snapshot.project_id===projectId&&snapshot.task_id===taskId)
 return <>
  <label>关联任务（可选）<select aria-label="关联任务（可选）" value={taskId??''} onChange={event=>onTask(event.target.value||null)}><option value="">不关联任务</option>{taskId&&!ownedTasks.some(task=>task.id===taskId)&&<option value={taskId}>已存任务（不可用）：{taskId}</option>}{ownedTasks.map(task=><option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
  <label>关联交接快照（可选）<select aria-label="关联交接快照（可选）" disabled={taskId?loading||!!error:!snapshotId} value={snapshotId??''} onChange={event=>onSnapshot(event.target.value||null)}><option value="">不关联快照</option>{snapshotId&&!owned.some(snapshot=>snapshot.id===snapshotId)&&<option value={snapshotId}>已存快照：{snapshotId}</option>}{owned.map(snapshot=><option key={snapshot.id} value={snapshot.id}>{formatDate(snapshot.created_at)} · {snapshot.id.slice(0,8)}</option>)}</select></label>
  {taskId?<><ReadFeedback loading={loading} error={error} label="读取关联任务快照" onRetry={onRetry}/>{!loading&&!error&&!owned.length&&<p className={s.muted}>该任务暂无已保存的交接快照。</p>}</>:<p className={s.muted}>先选择本项目任务，再选择该任务的交接快照。</p>}
 </>
}

export function SessionForm({projectId,tasks,item,onCancel,onSaved,onStateChange}:{projectId:string;tasks:Task[];item?:SessionIndex}&FormCallbacks){
 const [data,setData]=useState({title:item?.title??'',agent:item?.agent??'',summary:item?.summary??'',reference:item?.reference??'',task_id:item?.task_id??null,snapshot_id:item?.snapshot_id??null})
 const snapshotRead=useCallback(async()=>{
  if(!data.task_id)return {ok:true as const,value:[] as Snapshot[]}
  const flow=memoryResult(await window.projectHub.flow.detail({project_id:projectId,task_id:data.task_id}))
  return {ok:true as const,value:ownedSnapshots(flow,projectId,data.task_id)}
 },[projectId,data.task_id])
 const snapshots=useLatestResource(snapshotRead)
 const invalidTask=!!data.task_id&&!tasks.some(task=>task.id===data.task_id&&task.project_id===projectId)
 const missingSnapshot=!!data.task_id&&!!data.snapshot_id&&!snapshots.loading&&!snapshots.error&&!snapshots.data?.some(snapshot=>snapshot.id===data.snapshot_id)
 const disabled=invalidTask||missingSnapshot||(!!data.task_id&&(snapshots.loading||!!snapshots.error))
 const payload={project_id:projectId,id:item?.id??null,expected_revision:item?.revision??null,data}
 const draft=useFormDraft({scope:[projectId,'session',item?.id??'new'],values:data,reference:item??null,restore:setData})
 return <FormPanel draft={draft} heading="h2" title={item?'修改会话索引':'新增会话索引'} guardCancel={false} onCancel={onCancel} onSaved={onSaved} onStateChange={onStateChange} disabled={disabled} payload={payload} save={request_id=>window.projectHub.memory.saveSession({...payload,request_id})} readReceipt={request_id=>window.projectHub.receipts.read({operation:'memory.session-save',request_id,project_id:payload.project_id})} label="保存会话索引">
  <TextField label="会话标题（必填）" value={data.title} onChange={title=>setData(previous=>({...previous,title}))} required maxLength={150}/>
  <TextField label="Agent 名称" value={data.agent} onChange={agent=>setData(previous=>({...previous,agent}))} maxLength={200}/>
  <TextField label="会话摘要" value={data.summary} onChange={summary=>setData(previous=>({...previous,summary}))} multiline maxLength={10000}/>
  <TextField label="原始引用" value={data.reference} onChange={reference=>setData(previous=>({...previous,reference}))} multiline maxLength={10000}/>
  <SessionAssociations projectId={projectId} tasks={tasks} taskId={data.task_id} snapshotId={data.snapshot_id} snapshots={snapshots.data??[]} loading={snapshots.loading} error={snapshots.error} onTask={task_id=>setData(previous=>({...previous,task_id,snapshot_id:null}))} onSnapshot={snapshot_id=>setData(previous=>({...previous,snapshot_id}))} onRetry={snapshots.reload}/>
  {invalidTask&&<p role="alert" className={s.error}>已存任务不可用，请重新选择本项目任务。</p>}{missingSnapshot&&<p role="alert" className={s.error}>关联快照已不可用，请重新选择或取消关联。</p>}
 </FormPanel>
}
