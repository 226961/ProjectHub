import {useCallback,useEffect,useLayoutEffect,useState,type ComponentProps} from 'react'
import {StageBoard} from './StageBoard'
import {DecisionsPanel} from './Decisions'
import type {Decision} from '../../shared/decisions'
import type {Requirement} from '../../shared/requirements'
import {priorityLabel,projectStatusLabels,targetSection,taskAttention,taskStatusLabels,type ProjectDetail,type Phase,type Task,type ProjectTaskAttention,type ProjectOpenTarget} from '../../shared/projects'
import {PhaseAcceptance,ProgressReadTime} from './TaskProgress'
import {ActionIssues,NextStepSummary} from './ActionSummary'
import type {RecordPurpose} from '../lifecycle/ResultForm'
import {GitPanel} from './GitPanel'
import {HistoryRecord} from './HistoryRecord'
import {RequirementPool} from './RequirementPool'
import {SupervisionPanel} from './SupervisionPanel'
import {CloseoutPanel} from './CloseoutPanel'
import {TransferPanel} from './TransferPanel'
import type {Reminder} from '../../shared/supervision'
import {Icon} from '../ui/Icon'
import {useViewState} from '../ui/ViewState'
import {usePageNavigation} from '../ui/Shell'
import {MemoryPage} from '../memory/MemoryPage'
import {ContextPage} from '../memory/ContextPage'
import s from './workspace.module.css'
export type TaskSection='requirements'|'results'|'history'
export type Editor={kind:'decision';item?:Decision}|{kind:'project'}|{kind:'project-status'}|{kind:'phase';item?:Phase}|{kind:'task';item?:Task}|{kind:'task-status';item:Task}|{kind:'flow';item:Task;section?:TaskSection;purpose?:RecordPurpose}|{kind:'mainline'}|{kind:'requirement';item?:Requirement}|{kind:'requirement-status';item:Requirement}|{kind:'requirement-convert';item:Requirement}
export type ProjectSection='workspace'|'tasks'|'requirements'|'handoff'|'decisions'|'memory'|'resources'
export function ProjectView({detail,readAt,onEdit:edit,onRefresh:refresh,onUpdated,section='workspace',onSection:navigate,showProjectNav=true}:{detail:ProjectDetail;readAt?:Date;onEdit:(editor:Editor)=>void;onRefresh:()=>void;onUpdated?:()=>Promise<void>;section?:ProjectSection;onSection?:(section:ProjectSection)=>void;showProjectNav?:boolean}){
 const request=usePageNavigation()
 const onEdit=(editor:Editor)=>request(()=>edit(editor)),onRefresh=()=>request(refresh),onSection=navigate?(section:ProjectSection)=>request(()=>navigate(section)):undefined
 const {project:p,phases,tasks,requirements,history,progress,phase_progress,unassigned_progress,pending_acceptance_task_ids}=detail
 const [taskFilter,setTaskFilter]=useViewState(p.id+'.taskStatus','ALL'),[savedPhaseFilter,setPhaseFilter]=useViewState(p.id+'.taskPhase','ALL')
 const [groupOpen,setGroupOpen]=useViewState<Partial<Record<string,boolean>>>(p.id+'.taskGroups',{})
 const [taskMode,setTaskMode]=useViewState<'workbench'|'board'|'list'>(p.id+'.taskMode','workbench')
 const [taskEntry,setTaskEntry]=useViewState<ProjectTaskAttention|null>(p.id+'.taskEntry',null)
 const [recordTarget,setRecordTarget]=useViewState<ProjectOpenTarget|null>(p.id+'.recordTarget',null)
 const [requirementFilter,setRequirementFilter]=useViewState(p.id+'.requirements','ALL')
 const [issueTarget,setIssueTarget]=useState<{id:string}|null>(null)
 const [memoryEdit,setMemoryEdit]=useState<{edit:true}|null>(null)
 const [memorySyncTick,setMemorySyncTick]=useState(0)
 const [taskTarget,setTaskTarget]=useState<{id:string}|null>(null),[requirementTarget,setRequirementTarget]=useState<{id:string}|null>(null)
 const [locationError,setLocationError]=useState('')
 const current=phases.find(x=>x.id===p.current_phase_id),focus=tasks.find(x=>x.id===p.focus_task_id)
 const phaseIds=new Set(phases.map(phase=>phase.id)),ready=new Set(pending_acceptance_task_ids)
 const phaseFilter=savedPhaseFilter==='NONE'||phaseIds.has(savedPhaseFilter)?savedPhaseFilter:'ALL'
 const groupId=(task:Task)=>task.phase_id&&phaseIds.has(task.phase_id)?task.phase_id:'NONE'
 function matchesStatus(task:Task,filter=taskFilter){
  switch(filter){
   case 'ALL': return true
   case 'READY': return taskAttention(task,ready)==='READY'
   case 'NEEDS_VERIFICATION': return taskAttention(task,ready)==='NEEDS_VERIFICATION'
   case 'PENDING': return task.status==='IMPLEMENTED'||task.status==='VERIFIED'
   default: return task.status===filter
  }
 }
 function expandGroups(ids:Iterable<string>){
  setGroupOpen(previous=>({...previous,...Object.fromEntries(Array.from(ids,id=>[id,true]))}))
 }
 function selectAttention(filter:ProjectTaskAttention){
  setTaskFilter(filter);setPhaseFilter('ALL')
  const matching=tasks.filter(task=>matchesStatus(task,filter))
  expandGroups(new Set(matching.map(groupId)))
  if(matching.length===1)setTaskTarget({id:matching[0]!.id})
 }
 // 首页的分类入口只在本次进入时打开匹配组，之后尊重用户手动收起的状态。
 useLayoutEffect(()=>{
  if(section!=='tasks'||!taskEntry)return
  selectAttention(taskEntry);setTaskEntry(null)
 },[section,taskEntry])
 useEffect(()=>{
  if(!taskTarget||section!=='tasks')return
  const frame=requestAnimationFrame(()=>{
   const target=document.getElementById('task-'+taskTarget.id)
   target?.scrollIntoView({block:'center'});target?.focus({preventScroll:true})
   setTaskTarget(null)
  })
  return()=>cancelAnimationFrame(frame)
 },[taskTarget,section])
 /** 定位任务：清掉挡住它的筛选、展开分组并请求滚动聚焦；找不到时给出提示并返回 false。 */
 function focusTask(id:string):boolean{
  const task=tasks.find(item=>item.id===id)
  if(!task){setLocationError('当前项目中未找到这项任务，请刷新后重试。');return false}
  setLocationError('')
  // 只清除排除目标的筛选，组先展开，随后再滚动并聚焦任务。
  const group=groupId(task)
  if(!matchesStatus(task))setTaskFilter('ALL')
  if(phaseFilter!=='ALL'&&phaseFilter!==group)setPhaseFilter('ALL')
  expandGroups([group]);setTaskTarget({id})
  return true
 }
 /** 应用跨页目标：返回是否允许继续导航，避免目标不存在时跳到一个空页。 */
 function applyTarget(target:ProjectOpenTarget):boolean{
  if(target.kind==='task')return focusTask(target.id)
  if(target.kind==='requirements'){setRequirementFilter(target.status);setRequirementTarget(null);return true}
  if(target.kind==='issue')setIssueTarget({id:target.id})
  if(target.kind==='memory'&&target.edit)setMemoryEdit({edit:true})
  return true
 }
 function revealTask(id:string){request(()=>{if(focusTask(id))navigate?.('tasks')})}
 function revealRecord(target:ProjectOpenTarget){setRecordTarget(target)}
 const consumeRecordTarget=useCallback(()=>{
  if(!recordTarget)return
  const target=recordTarget
  // 先消费跨页请求，避免导航造成的重渲染重复打开或覆盖筛选。
  setRecordTarget(null)
  // 落点页签与 App 共用同一份映射，这里只负责筛选和定位。
  request(()=>{if(applyTarget(target))navigate?.(targetSection(target))})
 },[recordTarget])
 useLayoutEffect(consumeRecordTarget,[consumeRecordTarget])
 function revealRequirement(id:string){request(()=>{navigate?.('requirements');setRequirementTarget({id})})}
 const consumeRequirementTarget=useCallback(()=>setRequirementTarget(null),[])
 function openReminder(item:Reminder){
  const task=tasks.find(t=>t.id===item.id),phase=phases.find(p=>p.id===item.id)
  if(item.target==='REQUIREMENT'){revealRequirement(item.id);return}
  if(item.target==='MAINLINE'){onEdit({kind:'mainline'});return}
  if(item.target==='TASK'){revealTask(item.id);return}
  if(item.target==='PHASE'&&phase){onEdit({kind:'phase',item:phase});return}
  if(item.target==='TASK_STATUS'&&task){onEdit({kind:'task-status',item:task});return}
  if(item.target==='RESULTS'&&task){onEdit({kind:'flow',item:task,section:'results'});return}
  setLocationError('提醒指向的记录已不可用，请刷新后重试。')
 }
 const focusLink=focus?<button className={s.link} onClick={()=>onEdit({kind:'flow',item:focus,section:'requirements'})}>{focus.title}</button>:'未设置'
 // 主线条：项目内所有页签共享，避免概览与任务页各渲染一次主线大卡。
 const mainline=<div className={s.taskContext} aria-label="当前主线">
  <span><strong>当前阶段：</strong>{current?.name||'未设置'}</span>
  <span><strong>关注任务：</strong>{focusLink}</span>
  {current&&<PhaseAcceptance progress={phase_progress[current.id]!}/>}
  <button className={s.link} onClick={()=>onEdit({kind:'mainline'})}>调整主线</button>
 </div>
 const sectionLabels:Record<ProjectSection,string>={workspace:'概览',tasks:'阶段与任务',requirements:'需求池',handoff:'交接卡',decisions:'技术决策',memory:'记忆与恢复',resources:'资料与 Git'}
 const attention: {label:string;count:number;section:ProjectSection;filter?:ProjectTaskAttention}[] = [
  {label:'阻塞任务',count:progress.status_counts.BLOCKED,section:'tasks',filter:'BLOCKED'},
  {label:'待人工验收',count:ready.size,section:'tasks',filter:'READY'},
  {label:'需补验证',count:progress.status_counts.IMPLEMENTED+progress.status_counts.VERIFIED-ready.size,section:'tasks',filter:'NEEDS_VERIFICATION'},
  {label:'待处理需求',count:requirements.filter(r=>r.status==='NEW').length,section:'requirements'},
 ]
 function openAttention(item:typeof attention[number]){
  request(()=>{
   if(item.filter)selectAttention(item.filter)
   navigate?.(item.section)
  })
 }
 function renderTasks(){
  // 列表沿用项目详情的阶段及任务顺序；没有有效阶段的任务也不会掉出路线。
  const groups=phases.map((phase,index)=>({id:phase.id,name:phase.name,phase,order:index+1,progress:phase_progress[phase.id]!,tasks:[] as Task[]}))
  const byId=new Map(groups.map(group=>[group.id,group]))
  const direct={id:'NONE',name:phases.length?'未分配阶段':'直接管理的任务',phase:undefined,order:undefined,progress:unassigned_progress,tasks:[] as Task[]}
  for(const task of tasks)(byId.get(groupId(task))??direct).tasks.push(task)
  const visible=[...groups,...(direct.tasks.length||!phases.length||phaseFilter==='NONE'?[direct]:[])]
   .filter(group=>phaseFilter==='ALL'||group.id===phaseFilter)
   .map(group=>({...group,shown:group.tasks.filter(task=>matchesStatus(task))}))
  const shownCount=visible.reduce((count,group)=>count+group.shown.length,0)
  const defaultOpen=current?.id??(phases.length?null:'NONE')
  const activeFilters=taskFilter!=='ALL'||phaseFilter!=='ALL'
  const stageGroups:ComponentProps<typeof StageBoard>['groups']=visible.map(group=>({id:group.id,name:group.name,phase:group.phase,order:group.order,current:group.id===current?.id,open:groupOpen[group.id]??(group.id===defaultOpen),progress:group.progress,shown:group.shown,focusTaskId:p.focus_task_id,readyTaskIds:ready,requirements,onOpenChange:open=>setGroupOpen(previous=>({...previous,[group.id]:open})),onEdit,onRequirement:revealRequirement}))
  return <section className={s.section} aria-label="项目任务">
   <div className={s.titleRow}>
    <div><h2>任务工作面</h2><p className={s.muted}>{phases.length?`${phases.length} 个阶段 · 依照现有阶段顺序`:'没有阶段，也可以直接管理任务。'}</p></div>
    <div className={s.actions}><button className={s.secondary} onClick={()=>onEdit({kind:'phase'})}>新增阶段</button><button onClick={()=>onEdit({kind:'task'})}>新增任务</button></div>
   </div>
   <div className={s.taskToolbar}>
    <label className={s.inlineLabel}>筛选任务状态<select aria-label="筛选任务状态" value={taskFilter} onChange={e=>{
     const value=e.target.value;setTaskFilter(value)
     if(value!=='ALL')expandGroups(visible.filter(group=>group.tasks.some(task=>matchesStatus(task,value))).map(group=>group.id))
    }}><option value="ALL">全部任务</option><option value="PENDING">待验证与验收</option><option value="READY">待人工验收</option><option value="NEEDS_VERIFICATION">需补验证</option>{Object.entries(taskStatusLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
    <label className={s.inlineLabel}>筛选任务阶段<select aria-label="筛选任务阶段" value={phaseFilter} onChange={e=>{
     const value=e.target.value;setPhaseFilter(value);if(value!=='ALL')expandGroups([value])
    }}><option value="ALL">全部阶段</option><option value="NONE">未分配阶段</option>{phases.map(phase=><option key={phase.id} value={phase.id}>{phase.name}</option>)}</select></label>
    <div className={s.taskFilterNote}><span role="status">显示 {shownCount} / {tasks.length} 项</span>{activeFilters&&<button className={s.link} onClick={()=>{setTaskFilter('ALL');setPhaseFilter('ALL')}}>清除筛选</button>}</div>
   </div>
   {activeFilters&&<p className={s.muted}>筛选只影响任务列表，各组仍显示完整统计。</p>}
   <StageBoard mode={taskMode} groups={stageGroups} selectedTaskId={taskTarget?.id} currentPhaseId={current?.id??null} onModeChange={setTaskMode}/>
  </section>
 }
 return <>
  <div className={s.titleRow}><div><div className={s.rowHeading}><h1>{p.name}</h1><span className={p.status==='ACTIVE'?s.successTag:s.tag}>{projectStatusLabels[p.status]}</span></div><p className={s.muted}>{sectionLabels[section]} · {p.version||'版本未设置'}</p></div><div className={s.rowHeading}><ProgressReadTime at={readAt}/><button className={s.iconButton} onClick={onRefresh} aria-label="刷新" title="刷新"><Icon name="clock"/></button></div></div>
  {showProjectNav&&<nav className={s.projectTabs} aria-label="项目导航">{(Object.keys(sectionLabels) as ProjectSection[]).map(id=><button key={id} aria-current={section===id?'page':undefined} className={section===id?s.tabActive:''} onClick={()=>{if(section!==id)onSection?.(id)}}>{sectionLabels[id]}</button>)}</nav>}
  {mainline}
  {section==='workspace'&&<>
   <section className={s.section}><div className={s.titleRow}><h2>项目目标</h2><button className={s.link} onClick={()=>onEdit({kind:'project'})}>编辑目标</button></div><p className={s.clampText}>{p.goal||'尚未填写项目目标'}</p><button className={s.link} onClick={()=>onSection?.('resources')}>查看完整项目资料</button></section>
   <section className={s.section}><NextStepSummary memory={detail.action_summary.memory} onOpen={()=>revealRecord({kind:'memory'})} onEdit={()=>revealRecord({kind:'memory',edit:true})}/></section>
   <ActionIssues summary={detail.action_summary} blockedCount={progress.status_counts.BLOCKED} onTarget={revealRecord} onAllBlocked={()=>openAttention(attention[0]!)} onAllIssues={()=>revealRecord({kind:'memory'})}/>
   <section className={s.section} aria-label="快捷操作"><div className={s.titleRow}><h2>快捷操作</h2><span className={s.muted}>统计与全部任务见「阶段与任务」</span></div><div className={s.summaryGrid}>{attention.map(item=><button className={s.summaryButton} key={item.label} onClick={()=>openAttention(item)}><strong>{item.count}</strong><span>{item.label}</span></button>)}</div></section>
  </>}
  {section==='workspace'&&<SupervisionPanel id={p.id} revision={p.revision} directory={p.directory} onReminder={openReminder}/>}
  {locationError&&<p role="alert" className={s.error}>{locationError}</p>}
  {section==='tasks'&&renderTasks()}
  {section==='requirements'&&<RequirementPool filter={requirementFilter} onFilter={setRequirementFilter} requirements={requirements} onEdit={onEdit} onTask={revealTask} reveal={requirementTarget} onRevealHandled={consumeRequirementTarget}/>}
  {section==='handoff'&&<section className={s.section} aria-label="项目交接卡"><h2>选择本次交接的任务</h2><p className={s.muted}>先选择任务，再查看或保存不可变快照；返回列表不会冒充保存。</p>{!tasks.length&&<p>还没有任务，请先在阶段与任务中创建。</p>}{tasks.map(t=><article className={s.phase} key={t.id}><div className={s.phaseBody}><strong>{t.title}</strong><p className={s.muted}>{taskStatusLabels[t.status]}</p></div><button onClick={()=>onEdit({kind:'flow',item:t,section:'requirements'})}>打开交接与结果</button></article>)}</section>}
  {section==='decisions'&&<DecisionsPanel projectId={p.id} tasks={tasks} onEdit={item=>onEdit({kind:'decision',item})}/>}
  {section==='memory'&&<>
   <MemoryPage key={p.id} detail={detail} revealIssue={issueTarget} editMemory={memoryEdit} onEditMemoryOpened={()=>setMemoryEdit(null)} onUpdated={async()=>{await onUpdated?.();setMemorySyncTick(value=>value+1)}}/>
   <ContextPage key={p.id+':context'} projectId={p.id} refreshToken={`${p.revision}:${p.updated_at}:${memorySyncTick}`} onUpdated={onUpdated} overview={{phaseName:current?.name,nextStep:detail.action_summary.memory?.next_step,focusTitle:focus?.title,onOpenFocus:focus?()=>onEdit({kind:'flow',item:focus,section:'requirements'}):undefined}}/>
  </>}
  {section==='resources'&&<><section className={s.section} aria-label="项目资料"><div className={s.titleRow}><h2>项目资料</h2><div className={s.actions}><button className={s.secondary} onClick={()=>onEdit({kind:'project'})}>编辑项目</button><button className={s.link} onClick={()=>onEdit({kind:'project-status'})}>调整项目状态</button></div></div><dl className={s.detailFacts}>{[['项目目标',p.goal],['本地路径',p.directory],['当前版本',p.version],['技术栈',p.tech_stack],['标签',p.tags.join(' · ')],['优先级',priorityLabel(p.priority)]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className={s.pre}>{value||'未设置'}</dd></div>)}</dl></section><GitPanel detail={detail} onRefresh={onRefresh}/><CloseoutPanel detail={detail} onStatus={()=>onEdit({kind:'project-status'})} onUpdated={onUpdated}/><TransferPanel project={p.id} onUpdated={onUpdated}/><details className={s.section} aria-label="操作历史"><summary>项目操作历史（最近 100 条）</summary><p className={s.muted}>这是项目操作记录，不是 Git 提交历史；仅展示当前项目最近 100 条记录。</p><ol className={s.history}>{history.map(h=><li key={h.id}><HistoryRecord entry={h} context={detail}/></li>)}</ol></details></>}
 </>
}
