import {useEffect,useState} from 'react'
import {useViewState} from '../ui/ViewState'
import {projectStatusLabels,type ProjectSummary,type ProjectTaskAttention,type ProjectOpenTarget} from '../../shared/projects'
import {BlockReason,NextStepSummary} from './ActionSummary'
import {Icon} from '../ui/Icon'
import {ProgressReadTime,TaskProgressSummary} from './TaskProgress'
import s from './workspace.module.css'
import {AttentionQueue} from './AttentionQueue'

const actionLabels:Record<string,string>={'project.created':'注册项目','project.updated':'更新项目信息','task.created':'新增任务','task.updated':'更新任务','task.status':'调整任务状态','phase.created':'创建阶段','phase.updated':'调整阶段','mainline.changed':'调整当前主线','mainline.cleared':'清除失效关注','requirement.created':'收集新需求','requirement.converted':'需求转为任务','requirement.status':'调整需求状态','snapshot.saved':'保存交接快照','execution.recorded':'登记执行与验收','project.relinked':'重新关联目录','project.status':'调整项目状态'}
const date=(value:string)=>value?new Date(value).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'

type OverviewProps = {
 projects:ProjectSummary[]
 onOpen:(id:string,attention?:ProjectTaskAttention,target?:ProjectOpenTarget)=>void
 onCreate:()=>void
 onRefresh?:()=>void
 onOpenQueueTask?:(projectId:string,taskId:string,attention:ProjectTaskAttention)=>void
 readAt?:Date
}

/** 首页：处置队列作首屏主体；项目索引、统计筛选与最近动态默认收起。
 *  「需要你关注」只保留队列未覆盖的「新想法待处理」，待验收/需补验证/阻塞由队列承担。 */
export function Overview({projects,onOpen,onCreate,onRefresh,onOpenQueueTask,readAt}:OverviewProps){
 const [status,setStatus]=useViewState('overview.status','ALL'),[priority,setPriority]=useViewState('overview.priority','ALL'),[sort,setSort]=useViewState('overview.sort','updated')
 const [recent,setRecent]=useState<Awaited<ReturnType<typeof window.projectHub.data.recent>>|null>()
 useEffect(()=>{
  let active=true
  void window.projectHub.data.recent().then(r=>{if(active)setRecent(r)}).catch(()=>{if(active)setRecent(null)})
  return()=>{active=false}
 },[projects])
 const all=projects.map(p=>({...p,needs_verification_count:p.status_counts.IMPLEMENTED+p.status_counts.VERIFIED-p.pending_acceptance_count}))
 const filtered=all.filter(p=>(status==='ALL'||p.status===status)&&(priority==='ALL'||p.priority===Number(priority)))
  .sort((a,b)=>sort==='priority'?a.priority-b.priority||b.updated_at.localeCompare(a.updated_at):b.updated_at.localeCompare(a.updated_at))
 // 队列只覆盖待验收/需补验证/阻塞；此处仅补「新想法待处理」。
 const requirementInvolved=all.filter(p=>p.new_requirement_count>0)
 const requirementCount=requirementInvolved.reduce((n,p)=>n+p.new_requirement_count,0)
 const [reqExpanded,setReqExpanded]=useState(false)
 const reqVisible=reqExpanded||requirementInvolved.length<=2?requirementInvolved:[]
 return <>
  <div className={s.titleRow}>
   <div><h1>项目首页</h1><p className={s.muted}>先处理待办；项目列表、统计筛选与最近动态默认收起。</p></div>
   <div className={s.actions}>
    <ProgressReadTime at={readAt}/>
    {onRefresh&&<button className={s.secondary} onClick={onRefresh}>刷新项目</button>}
    <button onClick={onCreate}><Icon name="plus"/>注册项目</button>
   </div>
  </div>

  {/* 首屏主体：处置队列；无项目时直接给注册引导 */}
  {!projects.length&&<section className={s.card} aria-label="空状态"><p className={s.inlineEmpty}>还没有项目，可以先注册项目。</p></section>}
  <AttentionQueue projects={projects} onOpenTask={(projectId,taskId,attention)=>onOpenQueueTask?onOpenQueueTask(projectId,taskId,attention):onOpen(projectId,undefined,{kind:'task',id:taskId})}/>

  {/* 队列未覆盖的关注项：新想法待处理 */}
  {requirementCount>0&&<section className={s.card} aria-label="需要你关注" style={{marginTop:12}}>
   <div className={s.titleRow}><h2>需要你关注</h2>{status!=='ALL'&&<span className={s.muted}>统计全部状态项目</span>}</div>
   <div className={`${s.attention} ${s.attentionBlue}`}><Icon name="idea"/><div>
    <strong>新想法待处理<b>{requirementCount}</b></strong><span className={s.muted}> · {requirementInvolved.length} 个项目</span>
    {reqVisible.map(p=><button key={p.id} className={s.link} onClick={()=>onOpen(p.id,undefined,{kind:'requirements',status:'NEW'})}>{p.name}<Icon name="arrow" size={13}/></button>)}
    {requirementInvolved.length>2&&<button className={s.link} aria-expanded={reqExpanded} onClick={()=>setReqExpanded(v=>!v)}>{reqExpanded?'收起项目':`展开全部 ${requirementInvolved.length} 个项目`}</button>}
   </div></div>
  </section>}

  {/* 收起的项目索引与统计筛选 */}
  <details className={s.card} style={{marginTop:12}} aria-label="全部项目">
   <summary className={s.titleRow} style={{cursor:'pointer'}}><h2>全部项目（{filtered.length}）</h2><span className={s.muted}>展开筛选与统计</span></summary>
   <div className={s.filters}>
    <label>项目状态<select aria-label="项目状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="ALL">全部状态</option>{Object.entries(projectStatusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>项目优先级<select aria-label="项目优先级" value={priority} onChange={e=>setPriority(e.target.value)}><option value="ALL">全部优先级</option><option value="0">高</option><option value="1">中</option><option value="2">低</option></select></label>
    <label>排序<select aria-label="排序" value={sort} onChange={e=>setSort(e.target.value)}><option value="updated">最近更新</option><option value="priority">优先级优先</option></select></label>
   </div>
   {!filtered.length&&<p className={s.inlineEmpty}>{projects.length?'没有符合筛选条件的项目':'还没有项目，可以先注册项目。'}</p>}
   {filtered.map(p=><article key={p.id} className={s.projectProgressRow} aria-label={`项目：${p.name}`}>
    <div>
     <div className={s.rowHeading}><h3><button className={s.link} onClick={()=>onOpen(p.id)}>{p.name}</button></h3><span className={p.status==='ACTIVE'?s.successTag:s.tag}>{projectStatusLabels[p.status]}</span></div>
     <p className={s.clampText}>{p.goal||'尚未填写项目目标'}</p>
     <span className={s.muted}>{p.phase_count} 个阶段{p.phase_count===0?' · 可直接管理任务':''}</span>
    </div>
    <dl className={s.projectProgressFacts}>
     <div><dt>当前阶段</dt><dd>{p.current_phase_name||'未设置'}</dd></div>
     <div><dt>关注任务</dt><dd>{p.focus_task_title||'未设置'}</dd></div>
     <div><dd><NextStepSummary memory={p.action_summary.memory} onOpen={()=>onOpen(p.id,undefined,{kind:'memory'})}/></dd></div>
    </dl>
    <div>
     <TaskProgressSummary progress={p}/>
     {(p.pending_acceptance_count>0||p.needs_verification_count>0||p.blocked_count>0||p.new_requirement_count>0)&&<div className={s.progressLinks}>
      {p.pending_acceptance_count>0&&<button className={s.link} onClick={()=>onOpen(p.id,'READY')}>{p.pending_acceptance_count} 项待人工验收</button>}
      {p.needs_verification_count>0&&<button className={s.link} onClick={()=>onOpen(p.id,'NEEDS_VERIFICATION')}>{p.needs_verification_count} 项需补验证</button>}
      {p.blocked_count>0&&<button className={s.link} onClick={()=>onOpen(p.id,'BLOCKED')}>{p.blocked_count} 项阻塞</button>}
      {p.new_requirement_count>0&&<button className={s.link} onClick={()=>onOpen(p.id,undefined,{kind:'requirements',status:'NEW'})}>{p.new_requirement_count} 项待处理需求</button>}
     </div>}
     {p.action_summary.blocked_tasks.map(task=><div key={task.id} className={s.actionIssue}>
      <button className={s.link} onClick={()=>onOpen(p.id,undefined,{kind:'task',id:task.id})}>{task.title} · 查看阻塞依据</button>
      <BlockReason reason={task.reason} truncated={task.truncated}/>
     </div>)}
    </div>
    <button className={s.iconButton} aria-label={`打开项目 ${p.name}`} onClick={()=>onOpen(p.id)}><Icon name="arrow"/></button>
   </article>)}
   {!!filtered.length&&<p className={s.footnote}>常规推进排除延期和取消。任务数按当前状态统计，不能衡量工作量或交付结果。</p>}
  </details>

  {/* 收起的最近动态 */}
  <details className={s.card} style={{marginTop:12}} aria-label="最近动态">
   <summary className={s.titleRow} style={{cursor:'pointer'}}><h2>最近动态</h2><Icon name="clock"/></summary>
   {recent?.ok&&recent.value.length?recent.value.slice(0,6).map(r=><div key={r.id} className={s.activity}>
    <span className={s.activityIcon}><Icon name={r.action.includes('snapshot')?'card':r.action.includes('requirement')?'idea':'check'} size={15}/></span>
    <div><strong>{actionLabels[r.action]||'项目记录更新'}</strong><button className={s.link} onClick={()=>onOpen(r.project_id)}>{r.project_name}</button><small>{date(r.created_at)}{r.reason?' · '+r.reason:''}</small></div>
   </div>):<p className={s.muted}>{recent===undefined?'正在读取动态…':recent?.ok?'暂无动态':'最近动态读取失败'}</p>}
  </details>
 </>
}
