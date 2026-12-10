import {DecisionForm} from './Decisions'
import {FlowPanel} from '../lifecycle/FlowPanel'
import { RequirementForm, RequirementStatusForm, RequirementConversionForm } from './RequirementEditors'
import { useState } from 'react'
import { projectStatusLabels, taskStatusLabels, type Project, type Phase, type Task, type ProjectDetail, type ProjectStatus, type TaskStatus } from '../../shared/projects'
import { FormPanel, TextField, PriorityField, unwrap, type ConflictComparison } from './FormPanel'
import type { Editor } from './ProjectView'
import s from './workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

type Props = { onCancel: () => void; onSaved: (id: string) => Promise<void>; onUpdated?:()=>Promise<void> }
export function ProjectForm({ project, ...callbacks }: Props & { project?: Project }) {
  const [data, setData] = useState({ name: project?.name ?? '', directory: project?.directory ?? null, goal: project?.goal ?? '', tech_stack: project?.tech_stack ?? '', version: project?.version ?? '', priority: project?.priority ?? 1 })
  const [tags, setTags] = useState(project?.tags.join(', ') ?? '')
  const [pickerError, setPickerError] = useState('')
  const [picking, setPicking] = useState(false)
  const payload = { id: project?.id, expected_revision: project?.revision, data: { ...data, tags: tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) } }
  async function choose() {
    setPickerError(''); setPicking(true)
    try { const path = unwrap(await window.projectHub.projects.chooseDirectory()); if (path) setData(d => ({ ...d, directory: path })) }
    catch (error) { setPickerError(String(error)) }
    finally { setPicking(false) }
  }
  const draft=useFormDraft({scope:[project?.id??'new','project'],values:{data,tags},reference:project??null,restore:input=>{setData({...input.data,directory:project?.directory??input.data.directory});setTags(input.tags)}})
  return <FormPanel draft={draft} title={project ? '编辑项目' : '注册项目'} {...callbacks} payload={payload} save={request_id => window.projectHub.projects.saveProject({ ...payload, request_id })} label="保存项目">
    <TextField label="项目名称（必填）" value={data.name} onChange={name => setData({ ...data, name })} maxLength={100} required />
    <label>本地目录（可后补）<input readOnly value={data.directory ?? ''} placeholder="未关联目录" /></label>
    {!project?.directory && <div className={s.actions}><button type="button" className={s.secondary} onClick={() => void choose()} disabled={picking}>选择已有目录</button>{data.directory && <button type="button" className={s.link} onClick={() => setData({ ...data, directory: null })}>暂不关联</button>}</div>}
    <p className={s.muted}>{project?.directory ? '只保存目录关联；已有目录可在“资料与 Git”中重新关联。' : '只记录路径，不创建、移动、复制或删除项目文件。目录可在规划完成后关联。'}</p>
    {pickerError && <p role="alert" className={s.error}>{pickerError}</p>}
    <TextField label="项目目标" value={data.goal} onChange={goal => setData({ ...data, goal })} multiline maxLength={10000} />
    <div className={s.columns}><TextField label="技术栈" value={data.tech_stack} onChange={tech_stack => setData({ ...data, tech_stack })} /><TextField label="项目版本" value={data.version} onChange={version => setData({ ...data, version })} maxLength={100} /></div>
    <TextField label="标签（逗号分隔，最多 20 个）" value={tags} onChange={setTags} maxLength={620} />
    <PriorityField value={data.priority} onChange={priority => setData({ ...data, priority })} />
  </FormPanel>
}
function PhaseForm({ detail, item, ...callbacks }: Props & { detail: ProjectDetail; item?: Phase }) {
  const [data, setData] = useState({ name: item?.name ?? '', goal: item?.goal ?? '', position: item?.position ?? detail.phases.length })
  const [reason, setReason] = useState('')
  const changesGoal = item?.id === detail.project.current_phase_id && data.goal !== item?.goal
  const payload = { project_id: detail.project.id, id: item?.id, expected_revision: item?.revision, data, reason }
  const draft=useFormDraft({scope:[detail.project.id,'phase',item?.id??'new'],values:{data,reason},reference:item??null,restore:input=>{setData(input.data);setReason(input.reason)}})
  return <FormPanel draft={draft} title={item ? '编辑阶段' : '新增阶段'} {...callbacks} payload={payload} save={request_id => window.projectHub.projects.savePhase({ ...payload, request_id })} label={changesGoal ? "确认修改当前阶段目标" : "保存阶段"}>
    <TextField label="阶段名称（必填）" value={data.name} onChange={name => setData({ ...data, name })} maxLength={100} required />
    <TextField label="阶段目标" value={data.goal} onChange={goal => setData({ ...data, goal })} multiline maxLength={10000} />
    {changesGoal && <TextField label="目标变更原因（必填）" value={reason} onChange={setReason} required />}
    <label>阶段顺序（数字越小越靠前）<input type="number" min={0} max={100000} step={1} required value={data.position} onChange={e => setData({ ...data, position: Number(e.target.value) })} /></label>
  </FormPanel>
}
const taskContentLabels = {title:'任务标题',description:'任务目标与说明',scope:'允许修改范围',non_goals:'禁止修改范围',acceptance:'验收条件'}
type TaskContentField = keyof typeof taskContentLabels
const taskContentFields = Object.keys(taskContentLabels) as TaskContentField[]
const evidenceStatus = (status:TaskStatus|null) => status==='IMPLEMENTED'||status==='VERIFIED'||status==='ACCEPTED'
const acceptedLineage = (task:Task) => task.status==='ACCEPTED'||(task.status==='BLOCKED'&&task.resume_status==='ACCEPTED')

/** 显示提交时所依据的执行上下文与最新对象；只读取原项目的原任务，不自动合并草稿。 */
async function latestTask(projectId:string,taskId:string) {
  const detail=unwrap(await window.projectHub.projects.detail({project_id:projectId}))
  const item=detail.tasks.find(task=>task.id===taskId&&task.project_id===projectId)
  if(!item||detail.project.id!==projectId)throw new Error('最新项目中找不到原任务，草稿已保留。')
  return {detail,item}
}
function taskReviewFields(original:Task,latest:Task):ConflictComparison['fields'] {
  return [
    {label:'修订',original:original.revision,latest:latest.revision},
    {label:'状态',original:taskStatusLabels[original.status],latest:taskStatusLabels[latest.status]},
    {label:'解除阻塞后状态',original:original.resume_status&&taskStatusLabels[original.resume_status],latest:latest.resume_status&&taskStatusLabels[latest.resume_status]},
    {label:'工作轮次',original:original.work_epoch,latest:latest.work_epoch},
    {label:'当前执行',original:original.current_execution_id,latest:latest.current_execution_id},
  ]
}
function TaskForm({ detail: initialDetail, item: initialItem, ...callbacks }: Props & { detail: ProjectDetail; item?: Task }) {
  const [{detail,item},setBase]=useState({detail:initialDetail,item:initialItem})
  const [data, setData] = useState({ title: item?.title ?? '', description: item?.description ?? '', scope: item?.scope ?? '', non_goals: item?.non_goals ?? '', acceptance: item?.acceptance ?? '', priority: item?.priority ?? 1, phase_id: item?.phase_id ?? null })
  const [reason,setReason]=useState(''), [reopenReason,setReopenReason]=useState('')
  const [impactConfirmed,setImpactConfirmed]=useState(false), [reopenConfirmed,setReopenConfirmed]=useState(false)
  const clearsFocus = !!item && item.id === detail.project.focus_task_id && data.phase_id !== detail.project.current_phase_id
  const changedFields=item?taskContentFields.filter(field=>data[field].trim()!==item[field]):[]
  const changesContent=changedFields.length>0
  const needsReopen=Boolean(changesContent&&item&&acceptedLineage(item))
  const payload = { project_id: detail.project.id, id: item?.id, expected_revision: item?.revision, data, reason, ...(changesContent&&impactConfirmed?{impact_confirmed:true}:{}), ...(needsReopen&&reopenConfirmed?{reopen_confirmed:true,reopen_reason:reopenReason}:{} ) }
  const dirtyValues={data,reason,reopenReason}
  function setContent(field:TaskContentField,value:string){
    if(value.trim()!==data[field].trim()){setImpactConfirmed(false);setReopenConfirmed(false)}
    setData({...data,[field]:value})
  }
  async function reviewConflict(submitted:unknown):Promise<ConflictComparison> {
    if(!item)throw new Error('新增任务没有可对照的原对象。')
    const draft=(submitted as typeof payload).data
    const latest=await latestTask(detail.project.id,item.id)
    return {title:'任务已变化：对照提交草稿与最新任务',fields:[
      ...taskReviewFields(item,latest.item),
      ...taskContentFields.map(field=>({label:taskContentLabels[field],original:draft[field],latest:latest.item[field]})),
      {label:'所属阶段',original:detail.phases.find(phase=>phase.id===draft.phase_id)?.name??draft.phase_id,latest:latest.detail.phases.find(phase=>phase.id===latest.item.phase_id)?.name??latest.item.phase_id},
      {label:'优先级',original:draft.priority,latest:latest.item.priority},
    ],apply:()=>{setBase(latest);setImpactConfirmed(false);setReopenConfirmed(false)}}
  }
  const draft=useFormDraft({scope:[detail.project.id,'task',item?.id??'new'],values:dirtyValues,reference:item??null,restore:input=>{setData(input.data);setReason(input.reason);setReopenReason(input.reopenReason);setImpactConfirmed(false);setReopenConfirmed(false)}})
  return <FormPanel draft={draft} title={item ? '编辑任务' : '新增任务'} {...callbacks} onConflict={item?reviewConflict:undefined} payload={payload} dirtyValues={dirtyValues} disabled={changesContent&&!impactConfirmed||needsReopen&&(!reopenConfirmed||!reopenReason.trim())} save={request_id => window.projectHub.projects.saveTask({ ...payload, request_id })} readReceipt={request_id => window.projectHub.receipts.read({ operation: 'task.save', request_id, project_id: payload.project_id })} label={clearsFocus ? '确认移动并清除关注' : '保存任务'}>
    <TextField label="任务标题（必填）" value={data.title} onChange={title => setContent('title',title)} maxLength={150} required />
    <label>所属阶段<select aria-label="所属阶段" value={data.phase_id ?? ''} onChange={e => setData({ ...data, phase_id: e.target.value || null })}><option value="">暂不排入阶段</option>{detail.phases.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <PriorityField value={data.priority} onChange={priority => setData({ ...data, priority })} />
    <TextField label="任务目标与说明" value={data.description} onChange={description => setContent('description',description)} multiline maxLength={10000} />
    <div className={s.columns}><TextField label="允许修改范围" value={data.scope} onChange={scope => setContent('scope',scope)} multiline maxLength={10000} /><TextField label="禁止修改范围" value={data.non_goals} onChange={non_goals => setContent('non_goals',non_goals)} multiline maxLength={10000} /></div>
    <TextField label="验收条件" value={data.acceptance} onChange={acceptance => setContent('acceptance',acceptance)} multiline maxLength={10000} />
    {changesContent&&item&&<section className={s.warning} aria-label="任务变更影响">
      <strong>任务内容变更影响</strong><p>变更字段：{changedFields.map(field=>taskContentLabels[field]).join('、')}。</p>
      <TaskRoundImpact task={item} afterStatus={evidenceStatus(item.status)?'IN_PROGRESS':item.status} afterResume={item.status==='BLOCKED'&&evidenceStatus(item.resume_status)?'IN_PROGRESS':undefined}/>
      <p>只整理外部文档索引可维护项目资料，无需修改任务正文。</p>
      <label className={s.check}><input type="checkbox" checked={impactConfirmed} onChange={e=>setImpactConfirmed(e.target.checked)}/>我已核对上述影响，并确认修改任务内容</label>
      {needsReopen&&<ReopenConfirmation reason={reopenReason} setReason={value=>{setReopenReason(value);setReopenConfirmed(false)}} confirmed={reopenConfirmed} setConfirmed={setReopenConfirmed}/>}
    </section>}
    {clearsFocus && <><p className={s.warning}>该任务正在被关注。移出当前阶段后会清除关注关系，不会自动关注其他任务。</p><TextField label="移动原因（必填）" value={reason} onChange={setReason} required /></>}
  </FormPanel>
}
function MainlineForm({ detail, ...callbacks }: Props & { detail: ProjectDetail }) {
  const [phaseId, setPhaseId] = useState(detail.project.current_phase_id)
  const [taskId, setTaskId] = useState(detail.project.focus_task_id)
  const [reason, setReason] = useState('')
  const tasks = detail.tasks.filter(t => t.phase_id === phaseId && !['CANCELLED','DEFERRED','ACCEPTED'].includes(t.status))
  const payload = { project_id: detail.project.id, expected_revision: detail.project.revision, phase_id: phaseId, task_id: taskId, reason }
  const draft=useFormDraft({scope:[detail.project.id,'mainline'],values:{phaseId,taskId,reason},reference:detail.project,restore:input=>{setPhaseId(input.phaseId);setTaskId(input.taskId);setReason(input.reason)}})
  return <FormPanel draft={draft} title="调整主线" {...callbacks} payload={payload} save={request_id => window.projectHub.projects.setMainline({ ...payload, request_id })} label="确认调整主线">
    <p className={s.muted}>当前阶段代表主要目标。切换阶段会清空原关注选择；不会自动修改任何任务状态。</p>
    <label>当前阶段<select aria-label="当前阶段" value={phaseId ?? ''} onChange={e => { setPhaseId(e.target.value || null); setTaskId(null) }}><option value="">不设置当前阶段</option>{detail.phases.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>当前关注任务<select aria-label="当前关注任务" value={taskId ?? ''} disabled={!phaseId} onChange={e => setTaskId(e.target.value || null)}><option value="">不设置关注任务</option>{tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
    <TextField label="调整原因（必填）" value={reason} onChange={setReason} required multiline />
  </FormPanel>
}
function TaskRoundImpact({task,afterStatus,afterResume}:{task:Task;afterStatus:TaskStatus;afterResume?:TaskStatus}) {
  return <p>当前执行：{task.current_execution_id??'未关联'} → 未关联；工作轮次 {task.work_epoch} → {task.work_epoch+1}；状态：{taskStatusLabels[task.status]} → {taskStatusLabels[afterStatus]}。{afterResume&&` 解除阻塞后将进入${taskStatusLabels[afterResume]}。`}原执行、验证及验收记录保留。</p>
}
function ReopenConfirmation({reason,setReason,confirmed,setConfirmed}:{reason:string;setReason:(value:string)=>void;confirmed:boolean;setConfirmed:(value:boolean)=>void}) {
  return <><TextField label="已验收任务重开原因（必填）" value={reason} onChange={setReason} maxLength={1000} required/><label className={s.check}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>我明确确认重开此已验收任务</label></>
}
function TaskStatusForm({ detail: initialDetail, item: initialItem, ...callbacks }: Props & { detail: ProjectDetail; item: Task }) {
  const [{detail,item},setBase]=useState({detail:initialDetail,item:initialItem})
  const [status,setStatus]=useState<TaskStatus|'RESUME'>(item.status)
  const [reason,setReason]=useState(item.status==='BLOCKED'?item.block_reason:'')
  const [reopenReason,setReopenReason]=useState(''),[reopenConfirmed,setReopenConfirmed]=useState(false)
  const effectiveStatus=status==='RESUME'?item.resume_status:status
  const canTransition=Boolean(effectiveStatus&&(status==='RESUME'?item.status==='BLOCKED':!evidenceStatus(status)))
  const needsReopen=Boolean(canTransition&&effectiveStatus&&acceptedLineage(item)&&effectiveStatus!=='ACCEPTED'&&effectiveStatus!=='BLOCKED')
  // 与现有后端一致：直接切入进行中才开启新轮次；RESUME 和同状态提交不提示新轮次。
  const startsRound=!needsReopen&&status==='IN_PROGRESS'&&item.status!=='IN_PROGRESS'
  const clearsFocus=item.id===detail.project.focus_task_id&&['DEFERRED','CANCELLED'].includes(effectiveStatus??'')
  const payload={project_id:detail.project.id,task_id:item.id,expected_revision:item.revision,status,reason,...(needsReopen&&reopenConfirmed?{reopen_confirmed:true,reopen_reason:reopenReason}:{})}
  async function reviewConflict(submitted:unknown):Promise<ConflictComparison> {
    const draft=(submitted as typeof payload).status
    const latest=await latestTask(detail.project.id,item.id)
    return {title:'任务已变化：重新核对拟调整的状态',fields:[
      ...taskReviewFields(item,latest.item),
      {label:'提交目标 / 最新状态',original:draft==='RESUME'?'恢复阻塞前状态':taskStatusLabels[draft],latest:taskStatusLabels[latest.item.status]},
      {label:'阻塞原因',original:item.block_reason,latest:latest.item.block_reason},
    ],apply:()=>{setBase(latest);setReopenConfirmed(false)}}
  }
  const draft=useFormDraft({scope:[detail.project.id,'task-status',item.id],values:{status,reason,reopenReason},reference:item,restore:input=>{setStatus(input.status);setReason(input.reason);setReopenReason(input.reopenReason);setReopenConfirmed(false)}})
  return <FormPanel draft={draft} title="调整任务状态" {...callbacks} onConflict={reviewConflict} payload={payload} dirtyValues={{status,reason,reopenReason}} disabled={!canTransition||needsReopen&&(!reopenConfirmed||!reopenReason.trim())} save={request_id => window.projectHub.projects.transitionTask({ ...payload, request_id })} readReceipt={request_id => window.projectHub.receipts.read({ operation: 'task.transition', request_id, project_id: payload.project_id, task_id: payload.task_id })} label="确认任务状态">
    <p>{item.title} · 当前：{taskStatusLabels[item.status]}</p>
    <label>新任务状态<select aria-label="新任务状态" value={status} onChange={e=>{setStatus(e.target.value as TaskStatus|'RESUME');setReopenConfirmed(false)}}>{evidenceStatus(item.status)&&<option value={item.status} disabled>{taskStatusLabels[item.status]}</option>}{!canTransition&&status!==item.status&&<option value={status} disabled>原选择已失效，请重新选择</option>}{(['PLANNED','IN_PROGRESS','BLOCKED','DEFERRED','CANCELLED'] as const).map(value => <option key={value} value={value}>{taskStatusLabels[value]}</option>)}{item.status==='BLOCKED'&&<option value="RESUME">恢复阻塞前状态</option>}</select></label>
    <TextField label={status==='BLOCKED'||clearsFocus?'变更原因（必填）':'变更原因（可选）'} required={status==='BLOCKED'||clearsFocus} value={reason} onChange={setReason} multiline />
    {needsReopen&&effectiveStatus&&<section className={s.warning} aria-label="已验收任务重开影响"><strong>重开将结束当前验收状态</strong><TaskRoundImpact task={item} afterStatus={effectiveStatus}/><ReopenConfirmation reason={reopenReason} setReason={value=>{setReopenReason(value);setReopenConfirmed(false)}} confirmed={reopenConfirmed} setConfirmed={setReopenConfirmed}/></section>}
    {startsRound&&<section className={s.warning} aria-label="新工作轮次影响"><strong>本次操作将开启新工作轮次</strong><TaskRoundImpact task={item} afterStatus="IN_PROGRESS"/></section>}
    {acceptedLineage(item)&&effectiveStatus==='BLOCKED'&&<p className={s.muted}>暂时阻塞保留原轮次和证据；解除阻塞后可恢复原已验收状态。</p>}
    {clearsFocus && <p className={s.warning}>确认后清除该任务的关注关系，保留任务及全部历史。</p>}
    <p className={s.muted}>不提供独立的“已完成”选项。完成进度按“已实现 → 已验证 → 已验收”区分；请先取消编辑，再到“查看任务详情 → 执行与验收”登记对应依据，不能通过下拉框直接设置。</p>
  </FormPanel>
}
function ProjectStatusForm({ detail, ...callbacks }: Props & { detail: ProjectDetail }) {
  const [status, setStatus] = useState<ProjectStatus>(detail.project.status)
  const payload = { project_id: detail.project.id, expected_revision: detail.project.revision, status }
  const draft=useFormDraft({scope:[detail.project.id,'project-status'],values:{status},reference:detail.project,restore:input=>setStatus(input.status)})
  return <FormPanel draft={draft} title="调整项目状态" {...callbacks} payload={payload} dirtyValues={{status}} save={request_id => window.projectHub.projects.setProjectStatus({ ...payload, request_id })} readReceipt={request_id=>window.projectHub.receipts.read({operation:'project.status',request_id,project_id:detail.project.id})} label="确认项目状态">
    <label>项目状态<select aria-label="项目状态" value={status} onChange={e => setStatus(e.target.value as ProjectStatus)}>{Object.entries(projectStatusLabels).map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    <p className={s.muted}>暂停或归档不会删除任何数据，当前阶段与关注任务保留。可以随时恢复为进行中。</p>
  </FormPanel>
}
export function ProjectEditor({ editor, detail, ...callbacks }: Props & { editor: Editor; detail: ProjectDetail }) {
  switch (editor.kind) {
    case 'decision': return <DecisionForm detail={detail} item={editor.item} {...callbacks} />
    case 'flow': return <FlowPanel projectId={detail.project.id} taskId={editor.item.id} onClose={callbacks.onCancel} onChanged={callbacks.onUpdated} initialSection={editor.section} initialPurpose={editor.purpose} history={detail.history}/>
    case 'requirement': return <RequirementForm detail={detail} item={editor.item} {...callbacks} />
    case 'requirement-status': return <RequirementStatusForm detail={detail} item={editor.item} {...callbacks} />
    case 'requirement-convert': return <RequirementConversionForm detail={detail} item={editor.item} {...callbacks} />
    case 'project': return <ProjectForm project={detail.project} {...callbacks} />
    case 'phase': return <PhaseForm detail={detail} item={editor.item} {...callbacks} />
    case 'task': return <TaskForm detail={detail} item={editor.item} {...callbacks} />
    case 'mainline': return <MainlineForm detail={detail} {...callbacks} />
    case 'task-status': return <TaskStatusForm detail={detail} item={editor.item} {...callbacks} />
    case 'project-status': return <ProjectStatusForm detail={detail} {...callbacks} />
  }
}
