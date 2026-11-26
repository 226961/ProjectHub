import {taskStatusLabels,type TaskProgress,type TaskStatus} from '../../shared/projects'
import s from './workspace.module.css'

const statusOrder: TaskStatus[] = [
 'PLANNED','IN_PROGRESS','BLOCKED','IMPLEMENTED','VERIFIED','ACCEPTED','DEFERRED','CANCELLED',
]

// 项目和阶段直接显示状态名称与计数，不把八种当前状态解读为完成比例。
export function TaskStatusCounts({counts,complete=false}:{counts:TaskProgress['status_counts'];complete?:boolean}){
 return <ul className={s.statusCounts} aria-label="当前状态分布">
  {statusOrder.filter(status=>complete||counts[status]>0).map(status=><li key={status}>{taskStatusLabels[status]} <strong>{counts[status]}</strong></li>)}
 </ul>
}

export function TaskProgressSummary({progress,complete=false}:{progress:TaskProgress;complete?:boolean}){
 const {task_count,regular_task_count,status_counts}=progress
 return <div aria-label="任务状态统计">
  <p className={s.progressTotals}><strong>总任务 {task_count}</strong><span>常规推进 {regular_task_count}</span></p>
  {!task_count?<p className={s.muted}>尚无任务</p>:!regular_task_count?<p className={s.muted}>仅有延期或取消的任务</p>:null}
  {(complete||task_count>0)&&<TaskStatusCounts counts={status_counts} complete={complete}/>}
 </div>
}

export function PhaseAcceptance({progress}:{progress:TaskProgress}){
 const {task_count,regular_task_count,status_counts}=progress
 return <span className={s.phaseStats} aria-label="阶段验收统计">
  <strong>{task_count===0?'尚无任务':regular_task_count===0?'无常规推进任务':`已验收 ${status_counts.ACCEPTED} / 常规推进 ${regular_task_count}`}</strong>
  {task_count>0&&<span>{['总任务 '+task_count,status_counts.DEFERRED&&'延期 '+status_counts.DEFERRED,status_counts.CANCELLED&&'取消 '+status_counts.CANCELLED].filter(Boolean).join(' · ')}</span>}
 </span>
}

export function ProgressReadTime({at}:{at?:Date}){
 return at&&<span className={s.muted}>数据读取于 <time dateTime={at.toISOString()}>{at.toLocaleTimeString('zh-CN')}</time></span>
}
