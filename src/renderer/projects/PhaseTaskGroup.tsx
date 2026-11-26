import {priorityLabel,taskStatusLabels,type Phase,type Task,type TaskProgress} from '../../shared/projects'
import type {Requirement} from '../../shared/requirements'
import type {Editor} from './ProjectView'
import {BlockReason} from './ActionSummary'
import {TaskActions,TaskSources} from './TaskCardParts'
import {PhaseAcceptance,TaskStatusCounts} from './TaskProgress'
import s from './workspace.module.css'

type PhaseTaskGroupProps = {
 id:string
 name:string
 phase?:Phase
 order?:number
 current:boolean
 open:boolean
 progress:TaskProgress
 shown:Task[]
 focusTaskId:string|null
 readyTaskIds:Set<string>
 requirements:Requirement[]
 onOpenChange:(open:boolean)=>void
 onEdit:(editor:Editor)=>void
 onRequirement:(id:string)=>void
}

// 折叠头与状态分布始终使用后端全组统计，只有任务行和“显示 X/Y”受筛选影响。
export function PhaseTaskGroup({id,name,phase,order,current,open,progress,shown,focusTaskId,readyTaskIds,requirements,onOpenChange,onEdit,onRequirement}:PhaseTaskGroupProps){
 const counts=progress.status_counts
 const signals=[counts.IN_PROGRESS>0&&`进行中 ${counts.IN_PROGRESS}`,counts.BLOCKED>0&&`阻塞 ${counts.BLOCKED}`].filter(Boolean).join(' · ')
 return <details data-phase-id={id} aria-label={name} className={`${s.phaseGroup} ${current?s.currentPhaseGroup:''}`} open={open}
  onToggle={event=>{if(event.target===event.currentTarget&&event.currentTarget.open!==open)onOpenChange(event.currentTarget.open)}}>
  <summary className={s.phaseGroupHeader}>
   <span className={`${s.phaseIndex} ${current?s.phaseActive:''}`} aria-hidden="true">{order??'—'}</span>
   <span className={s.phaseGroupTitle}>
    <span className={s.rowHeading}><strong>{name}</strong>{current&&<span className={s.tag}>当前阶段</span>}</span>
    {phase&&<span className={s.phaseGoalPreview}>{phase.goal||'阶段目标尚未填写'}</span>}
   </span>
   <span className={s.phaseGroupNumbers}>
    <PhaseAcceptance progress={progress}/>
    {signals&&<span>{signals}</span>}
    <span className={s.muted}>显示 {shown.length} / {progress.task_count} 项</span>
   </span>
   <span className={s.phaseDisclosure} aria-hidden="true"/>
  </summary>
  {open&&<div className={s.phaseGroupBody}>
   <div className={s.phaseGroupTools}>
    <strong>全组状态</strong>
    {phase&&<button className={s.link} onClick={()=>onEdit({kind:'phase',item:phase})}>编辑阶段</button>}
   </div>
   <TaskStatusCounts counts={counts} complete/>
   {phase?.goal&&<details className={s.phaseGoalDetails}><summary>查看完整阶段目标</summary><p className={s.pre}>{phase.goal}</p></details>}
   {shown.length===0&&<p className={s.inlineEmpty}>{progress.task_count?'没有符合筛选条件的任务。':'这一组还没有任务。'}</p>}
   <div className={s.taskList}>{shown.map(task=><article id={`task-${task.id}`} tabIndex={-1} className={s.task} key={task.id} aria-label={`任务：${task.title}`}>
    <div className={s.titleRow}><h3>{task.title}{task.id===focusTaskId&&<span className={s.tag}>关注中</span>}</h3><span className={s.tag}>{taskStatusLabels[task.status]}</span></div>
    <p className={s.muted}>{!phase&&task.phase_id!==null&&'阶段关联失效 · '}{priorityLabel(task.priority)}优先级</p>
    {task.description&&<p className={s.clampText}>{task.description}</p>}
    {task.status==='BLOCKED'&&<BlockReason reason={task.block_reason}/>}
    <TaskSources task={task} requirements={requirements} onRequirement={onRequirement} buttonClass={s.link}/>
    <TaskActions task={task} ready={readyTaskIds.has(task.id)} onEdit={onEdit} className={s.actions} secondaryClass={s.secondary} linkClass={s.link}/>
   </article>)}</div>
  </div>}
 </details>
}
