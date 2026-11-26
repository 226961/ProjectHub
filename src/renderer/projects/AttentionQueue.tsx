import {useEffect,useMemo,useState} from 'react'
import {taskAttention,type ProjectDetail,ProjectSummary,ProjectTaskAttention,Task} from '../../shared/projects'
import type {Result} from '../../shared/contracts'
import s from './AttentionQueue.module.css'

type Category='ALL'|ProjectTaskAttention
export type QueueItem={projectId:string;projectName:string;task:Task;attention:ProjectTaskAttention}
type Failure={projectId:string;projectName:string;message:string}
type QueueResult={items:QueueItem[];failures:Failure[]}
const labels:Record<ProjectTaskAttention,string>={READY:'待人工验收',NEEDS_VERIFICATION:'需补验证',BLOCKED:'已阻塞'}
const rank:Record<ProjectTaskAttention,number>={READY:0,NEEDS_VERIFICATION:1,BLOCKED:2}
const pageSize=10

// 列表计数只负责预选，类别和验收资格始终由同一次项目详情确定。
export function queueCandidates(projects:ProjectSummary[],projectId:string,category:Category){
 return projects.filter(p=>{
  if(projectId!=='ALL'&&p.id!==projectId)return false
  const ready=p.pending_acceptance_count>0
  const needs=p.status_counts.IMPLEMENTED+p.status_counts.VERIFIED-p.pending_acceptance_count>0
  const blocked=p.blocked_count>0
  return category==='ALL'?ready||needs||blocked:category==='READY'?ready:category==='NEEDS_VERIFICATION'?needs:blocked
 })
}

export function queueItems(detail:ProjectDetail,category:Category):QueueItem[]{
 const ready=new Set(detail.pending_acceptance_task_ids)
 return detail.tasks.flatMap(task=>{
  const attention=taskAttention(task,ready)
  return attention&&(category==='ALL'||attention===category)?[{projectId:detail.project.id,projectName:detail.project.name,task,attention}]:[]
 })
}

export function filterQueue(items:QueueItem[],query:string){
 const keyword=query.trim().toLocaleLowerCase()
 return items.filter(item=>`${item.projectName} ${item.task.id} ${item.task.title}`.toLocaleLowerCase().includes(keyword))
  .sort((a,b)=>rank[a.attention]-rank[b.attention]||b.task.updated_at.localeCompare(a.task.updated_at)||a.projectId.localeCompare(b.projectId)||a.task.id.localeCompare(b.task.id))
}

// 限制同时进行的详情读取数；取消后不再启动后续项目，也不发布过期结果。
export async function loadQueue(projects:ProjectSummary[],category:Category,read:(id:string)=>Promise<Result<ProjectDetail>>,cancelled:()=>boolean):Promise<QueueResult>{
 const result:QueueResult={items:[],failures:[]}
 let next=0
 async function worker(){
  while(!cancelled()){
   const project=projects[next++]
   if(!project)return
   try{
    const response=await read(project.id)
    if(cancelled())return
    if(response.ok)result.items.push(...queueItems(response.value,category))
    else result.failures.push({projectId:project.id,projectName:project.name,message:response.error.message})
   }catch(error){
    if(cancelled())return
    result.failures.push({projectId:project.id,projectName:project.name,message:error instanceof Error?error.message:'读取失败'})
   }
  }
 }
 await Promise.all(Array.from({length:Math.min(4,projects.length)},()=>worker()))
 return result
}

export function AttentionQueue({projects,onOpenTask}:{projects:ProjectSummary[];onOpenTask:(projectId:string,taskId:string,attention:ProjectTaskAttention)=>void}){
 const [projectId,setProjectId]=useState('ALL'),[category,setCategory]=useState<Category>('ALL'),[query,setQuery]=useState('')
 const [page,setPage]=useState(1),[attempt,setAttempt]=useState(0)
 const [state,setState]=useState<{key:string;loading:boolean;result:QueueResult}>({key:'',loading:true,result:{items:[],failures:[]}})
 const candidates=useMemo(()=>queueCandidates(projects,projectId,category),[projects,projectId,category])
 const key=JSON.stringify([projectId,category,attempt,candidates.map(p=>[p.id,p.revision,p.updated_at,p.pending_acceptance_count,p.blocked_count,p.status_counts.IMPLEMENTED,p.status_counts.VERIFIED])])
 useEffect(()=>{
  let cancelled=false
  setState({key,loading:true,result:{items:[],failures:[]}})
  void loadQueue(candidates,category,id=>window.projectHub.projects.detail({project_id:id}),()=>cancelled).then(result=>{
   if(!cancelled)setState({key,loading:false,result})
  })
  return()=>{cancelled=true}
 },[candidates,category,key])
 const loading=state.key!==key||state.loading
 const items=useMemo(()=>filterQueue(loading?[]:state.result.items,query),[loading,state.result.items,query])
 const pages=Math.max(1,Math.ceil(items.length/pageSize)),currentPage=Math.min(page,pages)
 const shown=items.slice((currentPage-1)*pageSize,currentPage*pageSize)
 return <section className={s.queue} aria-label="处置队列">
  <header className={s.heading}><div><h2>处置队列</h2><p>集中查看待人工验收、需补验证和阻塞任务。打开任务后请重新核对当前详情。</p></div><button type="button" onClick={()=>{setPage(1);setAttempt(n=>n+1)}}>刷新队列</button></header>
  <div className={s.filters}>
   <label>项目<select aria-label="队列项目" value={projectId} onChange={e=>{setProjectId(e.target.value);setPage(1)}}><option value="ALL">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label>类别<select aria-label="队列类别" value={category} onChange={e=>{setCategory(e.target.value as Category);setPage(1)}}><option value="ALL">全部类别</option><option value="READY">待人工验收</option><option value="NEEDS_VERIFICATION">需补验证</option><option value="BLOCKED">已阻塞</option></select></label>
   <label>关键词<input type="search" aria-label="队列关键词" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}} placeholder="任务或项目名称"/></label>
  </div>
  {loading?<p className={s.message} role="status">正在读取项目详情…</p>:<>
   {state.result.failures.length>0&&<div className={s.warning} role="alert"><strong>结果不完整，以下项目读取失败</strong>{state.result.failures.map(f=><div key={f.projectId}><span>{f.projectName}：{f.message}</span> <button type="button" onClick={()=>{setAttempt(n=>n+1);setPage(1)}}>重试 {f.projectName}</button></div>)}</div>}
   <p className={s.count} role="status">{state.result.failures.length?'已读取结果':'符合条件'} {items.length} 项</p>
   {!items.length?<p className={s.message}>{state.result.failures.length?'已读取项目中没有符合条件的任务。':'没有符合条件的任务。'}</p>:<div className={s.rows}>{shown.map(item=><article className={s.row} key={`${item.projectId}:${item.task.id}`}>
    <div><span className={`${s.tag} ${s[item.attention]}`}>{labels[item.attention]}</span><h3>{item.task.title}</h3><p>{item.projectName} · {item.task.id}</p>{item.attention==='BLOCKED'&&<p className={s.reason}><strong>阻塞原因：</strong>{item.task.block_reason||'未记录阻塞原因'}</p>}</div>
    <button type="button" onClick={()=>onOpenTask(item.projectId,item.task.id,item.attention)}>打开任务<span className={s.srOnly}> {item.task.title}（{item.projectName}）</span></button>
   </article>)}</div>}
   {items.length>0&&<nav className={s.pagination} aria-label="队列分页"><button type="button" disabled={currentPage===1} onClick={()=>setPage(Math.max(1,currentPage-1))}>上一页</button><span>第 {currentPage} / {pages} 页</span><button type="button" disabled={currentPage===pages} onClick={()=>setPage(currentPage+1)}>下一页</button></nav>}
  </>}
 </section>
}
