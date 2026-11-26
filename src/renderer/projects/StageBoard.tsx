import type {ComponentProps} from 'react'
import {useEffect,useRef,useState} from 'react'
import {priorityLabel,taskStatusLabels,type Task} from '../../shared/projects'
import {BlockReason} from './ActionSummary'
import {PhaseTaskGroup} from './PhaseTaskGroup'
import {TaskActions,TaskSources} from './TaskCardParts'
import {taskQuickAction} from './TaskQuickAction'
import {PhaseAcceptance,TaskStatusCounts} from './TaskProgress'
import s from './StageBoard.module.css'

type StageBoardProps={
 mode:'workbench'|'board'|'list'
 groups:ReadonlyArray<ComponentProps<typeof PhaseTaskGroup>>
 selectedTaskId?:string|null
 currentPhaseId?:string|null
 onModeChange:(mode:'workbench'|'board'|'list')=>void
}

/** 工作台精简任务卡：标题、状态、优先级、阻塞原因与一个主动作；完整编辑进任务详情。 */
function WorkbenchTask({task,group,selected}:{task:Task;group:ComponentProps<typeof PhaseTaskGroup>;selected:boolean}){
 const quickAction=taskQuickAction(task,group.readyTaskIds.has(task.id))
 return <article id={`task-${task.id}`} tabIndex={-1} aria-label={`任务：${task.title}`} aria-current={selected?'true':undefined} className={`${s.task} ${selected?s.selectedTask:''}`}>
  <div className={s.taskHeading}>
   <span className={s.taskPriority}>{priorityLabel(task.priority)}优先级</span>
   <span className={s.taskStatus}>{taskStatusLabels[task.status]}</span>
  </div>
  <h4>{task.title}{task.id===group.focusTaskId&&<span className={s.focusTag}>关注中</span>}</h4>
  {!group.phase&&task.phase_id!==null&&<p className={s.muted}>阶段关联失效</p>}
  {task.status==='BLOCKED'&&<BlockReason reason={task.block_reason}/>}
  <div className={s.taskActions}>
   <button type="button" onClick={()=>group.onEdit(quickAction.editor)}>{quickAction.label}</button>
   <button type="button" className={s.textButton} onClick={()=>group.onEdit({kind:'flow',item:task,section:'requirements'})}>查看任务详情</button>
  </div>
 </article>
}

/** 左阶段列表 + 右当前阶段任务；阶段板与折叠清单保留为「全部任务」视图。 */
export function StageBoard({mode,groups,selectedTaskId=null,currentPhaseId=null,onModeChange}:StageBoardProps){
 return <section className={s.root} aria-label="阶段路线">
  <header className={s.toolbar}>
   <div className={s.heading}><h2>{mode==='workbench'?'任务工作台':'阶段路线'}</h2><p>{mode==='workbench'?'左侧选阶段，右侧只看当前阶段任务。':'按现有阶段顺序展示，不代表任务依赖。'}</p>
    {mode==='board'&&<p id="stage-board-guide">板内可上下、左右滚动。完整任务说明见任务详情，完整阶段目标见折叠清单。</p>}
   </div>
   <div className={s.modeSwitch} role="group" aria-label="任务布局">
    <button type="button" aria-pressed={mode==='workbench'} className={mode==='workbench'?s.modeActive:''} onClick={()=>onModeChange('workbench')}>工作台</button>
    <button type="button" aria-pressed={mode==='board'} className={mode==='board'?s.modeActive:''} onClick={()=>onModeChange('board')}>阶段板</button>
    <button type="button" aria-pressed={mode==='list'} className={mode==='list'?s.modeActive:''} onClick={()=>onModeChange('list')}>折叠清单</button>
   </div>
  </header>
  {mode==='list'
   ?<div className={s.list}>{groups.map(group=><PhaseTaskGroup key={group.id} {...group}/>)}</div>
   :mode==='board'
   ?<div className={s.boardViewport} tabIndex={0} role="region" aria-label="阶段板滚动区" aria-describedby="stage-board-guide">
    {groups.length===0
     ?<p className={s.empty}>没有可显示的阶段组。</p>
     :<div className={s.stages}>{groups.map(group=><section key={group.id} data-phase-id={group.id} aria-label={group.name} className={`${s.stage} ${group.current?s.current:''}`}>
      <header className={s.stageHeader}>
       <span className={s.stageIndex}>阶段 {group.order??'—'}{group.current?' / 当前':''}</span>
       <h3>{group.name}</h3>
       {group.phase&&<p className={s.goal}>{group.phase.goal||'阶段目标尚未填写'}</p>}
       <div className={s.statistics}>
        <PhaseAcceptance progress={group.progress}/>
        <TaskStatusCounts counts={group.progress.status_counts} complete/>
        <span className={s.shownCount}>显示 {group.shown.length} / {group.progress.task_count} 项</span>
       </div>
       {group.phase&&<button type="button" className={s.textButton} onClick={()=>group.onEdit({kind:'phase',item:group.phase})}>编辑阶段</button>}
      </header>
      <div className={s.taskCards}>
       {group.shown.length===0
        ?<p className={s.empty}>{group.progress.task_count?'没有符合筛选条件的任务。':'这一组还没有任务。'}</p>
        :group.shown.map(task=>{
         return <article key={task.id} id={`task-${task.id}`} tabIndex={-1} aria-label={`任务：${task.title}`} aria-current={selectedTaskId===task.id?'true':undefined} className={`${s.task} ${selectedTaskId===task.id?s.selectedTask:''}`}>
          <div className={s.taskHeading}>
           <span className={s.taskPriority}>{priorityLabel(task.priority)}优先级</span>
           <span className={s.taskStatus}>{taskStatusLabels[task.status]}</span>
          </div>
          <h4>{task.title}{task.id===group.focusTaskId&&<span className={s.focusTag}>关注中</span>}</h4>
          {!group.phase&&task.phase_id!==null&&<p className={s.muted}>阶段关联失效</p>}
          {task.description&&<p className={s.description}>{task.description}</p>}
          {task.status==='BLOCKED'&&<BlockReason reason={task.block_reason}/>}
          <TaskSources task={task} requirements={group.requirements} onRequirement={group.onRequirement} className={s.source} buttonClass={s.textButton} buttonType="button"/>
          <TaskActions task={task} ready={group.readyTaskIds.has(task.id)} onEdit={group.onEdit} className={s.taskActions} secondaryClass={s.secondary} linkClass={s.textButton} buttonType="button"/>
         </article>
        })}
      </div>
     </section>)}</div>}
   </div>
   :<Workbench groups={groups} selectedTaskId={selectedTaskId} currentPhaseId={currentPhaseId}/>}
 </section>
}

/** 工作台主体：窄栏阶段列表 + 右侧只渲染选中阶段的任务卡（受控选中，非锚点滚动）。 */
function Workbench({groups,selectedTaskId,currentPhaseId}:{groups:ReadonlyArray<ComponentProps<typeof PhaseTaskGroup>>;selectedTaskId:string|null;currentPhaseId:string|null}){
 // 默认聚焦当前阶段；无当前阶段时回退到第一个有任务的组。
 const fallback=groups.find(g=>g.id===currentPhaseId)??groups.find(g=>g.shown.length>0)??groups[0]
 const [selectedPhaseId,setSelectedPhaseId]=useState<string|null>(fallback?.id??null)
 const tasksRef=useRef<HTMLDivElement>(null)
 // 切换阶段时右侧任务区回到顶部，避免沿用上一阶段的滚动位置。
 useEffect(()=>{tasksRef.current?.scrollTo({top:0})},[selectedPhaseId])
 // 跨页定位任务时，若目标任务不在当前选中阶段，先切到它所属的阶段。
 useEffect(()=>{
  if(!selectedTaskId)return
  const owner=groups.find(g=>g.shown.some(t=>t.id===selectedTaskId))
  if(owner&&owner.id!==selectedPhaseId)setSelectedPhaseId(owner.id)
 },[selectedTaskId,groups,selectedPhaseId])
 // 阶段组被筛选掉时，回退到仍可见的组，避免右侧空白。
 const active=groups.find(g=>g.id===selectedPhaseId)??fallback
 return <div className={s.workbench}>
  <nav className={s.phaseRail} aria-label="阶段列表">
   {groups.map(group=><button key={group.id} type="button" onClick={()=>setSelectedPhaseId(group.id)} className={`${s.phaseRailItem} ${active?.id===group.id?s.phaseRailActive:''}`} aria-current={active?.id===group.id?'true':undefined}>
    <span className={s.phaseRailName}>{group.order!=null?`${group.order}. `:''}{group.name}{group.current&&<span className={s.focusTag}>当前</span>}</span>
    <span className={s.phaseRailCounts}>{group.shown.length} 项{group.progress.status_counts.BLOCKED>0?` · 阻塞 ${group.progress.status_counts.BLOCKED}`:''}</span>
   </button>)}
  </nav>
  <div className={s.workbenchTasks} ref={tasksRef}>
   {active&&<section key={active.id} data-phase-id={active.id} aria-label={active.name} className={s.workbenchPhase}>
    <header className={s.workbenchPhaseHead}>
     <h3>{active.name}{active.current&&<span className={s.focusTag}>当前阶段</span>}</h3>
     <div className={s.rowBetween}><PhaseAcceptance progress={active.progress}/>{active.phase&&<button type="button" className={s.textButton} onClick={()=>active.onEdit({kind:'phase',item:active.phase})}>编辑阶段</button>}</div>
    </header>
    <div className={s.taskCards}>
     {active.shown.length===0
      ?<p className={s.empty}>{active.progress.task_count?'没有符合筛选条件的任务。':'这一组还没有任务。'}</p>
      :active.shown.map(task=><WorkbenchTask key={task.id} task={task} group={active} selected={selectedTaskId===task.id}/>)}
    </div>
   </section>}
  </div>
 </div>
}
