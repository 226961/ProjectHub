import {useCallback,useRef,useState,type ReactNode,type RefObject} from 'react'
import {executionOutcomeLabels} from '../../shared/lifecycle'
import type {HistoryItem,PageResult,TaskSearchItem} from '../../shared/history'
import type {ProjectSummary,TaskStatus} from '../../shared/projects'
import {taskStatusLabels} from '../../shared/projects'
import {useViewState} from '../ui/ViewState'
import {unwrap} from '../projects/FormPanel'
import {changeFilters,changeTaskFilters,defaultFilters,defaultTaskFilters,filtersToQuery,taskFiltersToQuery,type HistoryTab,type ReadState} from './query'
import {useHistoryFilterOptions,useHistoryFilters,useHistoryTable} from './state'
import s from '../projects/workspace.module.css'
import h from './history.module.css'

type PaginationProps={page:number;pageSize:number;pages:number;loading:boolean;error:string;onPage:(page:number)=>void;onPageSizeChange:(pageSize:number)=>void}
function Pagination({page,pageSize,pages,loading,error,onPage,onPageSizeChange}:PaginationProps){
 return <div className={h.pagination} aria-label="历史分页"><label>每页条数<select aria-label="历史每页条数" value={pageSize} onChange={event=>onPageSizeChange(Number(event.target.value))}>{[25,50,100].map(size=><option key={size} value={size}>{size} 条</option>)}</select></label><span>第 {page} 页 / 共 {pages} 页</span><button className={s.secondary} disabled={loading||!!error||page<=1} onClick={()=>onPage(page-1)}>上一页</button><button className={s.secondary} disabled={loading||!!error||page>=pages} onClick={()=>onPage(page+1)}>下一页</button></div>
}

type ResultStateProps<T>={state:ReadState<PageResult<T>>;onRetry:()=>void}
type ResultProps<T>=ResultStateProps<T>&{onOpen:(item:T,anchor:HTMLElement)=>void}
type ResultListProps<T>=ResultStateProps<T>&{
 label:string
 countUnit:string
 loadingText:string
 emptySubject:string
 renderItem:(item:T)=>ReactNode
}

/** 各历史页共用查询状态和结果容器，记录的字段与打开方式由调用方保留。 */
function HistoryResultList<T>({state,onRetry,label,countUnit,loadingText,emptySubject,renderItem}:ResultListProps<T>){
 if(state.loading)return <p role="status">{loadingText}</p>
 if(state.error)return <div role="alert" className={s.error}><p>{state.error}</p><button onClick={onRetry}>重试查询</button></div>
 if(!state.data)return null
 const {items,total}=state.data
 return <section aria-label={label}>
  <p role="status">共 {total} {countUnit}</p>
  {!items.length&&<p className={s.muted}>{`没有符合条件的${emptySubject}。请调整筛选条件或返回上一页。`}</p>}
  <div className={h.records}>{items.map(renderItem)}</div>
 </section>
}

export function HistoryResults({state,tab,onRetry,onOpen}:ResultProps<HistoryItem>&{tab:Exclude<HistoryTab,'tasks'>}){
 return <HistoryResultList state={state} onRetry={onRetry} label={tab==='executions'?'执行查询结果':'待验收查询结果'}
  countUnit={tab==='executions'?'条执行记录':'项待验收任务'} loadingText="正在查询本地执行记录…" emptySubject="记录"
  renderItem={item=><article key={item.id} className={s.task} data-execution-id={item.id} data-history-anchor={`execution-${item.id}`}>
   <div className={s.titleRow}><h2>{item.project_name} / {item.task_title}</h2><span className={s.tag}>{executionOutcomeLabels[item.outcome]}</span></div>
   <p className={s.pre}>{item.summary}</p>
   <p className={s.muted}>{taskStatusLabels[item.task_status]} · 执行第 {item.work_epoch} 轮{item.work_epoch!==item.current_work_epoch?' · 旧轮次':item.id===item.current_execution_id?' · 当前目标执行':' · 历史执行'} · {item.actor}</p>
   <div className={s.titleRow}><time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('zh-CN')}</time><button className={s.secondary} onClick={event=>onOpen(item,event.currentTarget.closest('article') as HTMLElement)}>查看执行详情</button></div>
  </article>}/>
}
export function HistoryPage({projects,onOpen}:{projects:ProjectSummary[];onOpen:(item:HistoryItem|TaskSearchItem,anchor:HTMLElement)=>void}){
 const [tab,setTab]=useViewState<HistoryTab>('history.tab','executions')
 const rememberScroll=useRef<(()=>void)|null>(null)
 function switchTab(next:HistoryTab){if(next===tab)return;rememberScroll.current?.();setTab(next)}
 return <div>
  <div className={s.titleRow}><div><h1>执行历史、待验收与历史任务</h1><p className={s.muted}>跨项目查询执行记录和任务；查看历史不会修改任务状态或当前主线。</p></div></div>
  <nav className={s.projectTabs} aria-label="历史查询导航">{([{id:'executions',label:'执行历史'},{id:'pending',label:'待验收'},{id:'tasks',label:'历史任务'}] as const).map(item=><button key={item.id} aria-current={tab===item.id?'page':undefined} className={tab===item.id?s.tabActive:''} onClick={()=>switchTab(item.id)}>{item.label}</button>)}</nav>
  {tab==='tasks'?<HistoryTaskPage projects={projects} onOpen={onOpen} rememberScroll={rememberScroll}/>:<HistoryExecutionPage projects={projects} tab={tab} onOpen={onOpen} rememberScroll={rememberScroll}/>}
 </div>
}
function HistoryExecutionPage({projects,onOpen,tab,rememberScroll}:{projects:ProjectSummary[];onOpen:(item:HistoryItem,anchor:HTMLElement)=>void;tab:Exclude<HistoryTab,'tasks'>;rememberScroll:RefObject<(()=>void)|null>}){
 const executionState=useHistoryFilters('history.executions',defaultFilters)
 const pendingState=useHistoryFilters('history.pending',defaultFilters)
 const {filters,setFilters,scroll,setScroll}=tab==='executions'?executionState:pendingState
 const [retry,setRetry]=useState(0)
 const read=useCallback(async()=>{const query=filtersToQuery(filters,tab);return unwrap(await (tab==='executions'?window.projectHub.history.executions(query):window.projectHub.history.pendingAcceptance(query)))},[filters,tab])
 const {state,pages,change,page,reset}=useHistoryTable({filters,setFilters,initialFilters:defaultFilters,scroll,setScroll,rememberScroll,read,changeFilters,retry})
 const readTasks=useCallback(async()=>unwrap(await window.projectHub.projects.detail({project_id:filters.project_id})).tasks,[filters.project_id])
 const taskOptions=useHistoryFilterOptions(filters.project_id,retry,readTasks)
 const {items:tasks,loading:taskLoading,error:taskError}=taskOptions
 return <div>
  <section className={s.section} aria-label="历史筛选">
   <div className={h.filters}>
    <label>筛选项目<select aria-label="筛选历史项目" value={filters.project_id} onChange={event=>change({project_id:event.target.value})}><option value="">全部项目（含暂停与归档）</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>筛选任务<select aria-label="筛选历史任务" value={filters.task_id} disabled={!filters.project_id||taskLoading||!!taskError} onChange={event=>change({task_id:event.target.value})}><option value="">{taskLoading?'正在读取任务…':filters.project_id?'全部任务':'先选择项目'}</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
    <label>关键词<input aria-label="历史关键词" type="search" maxLength={1000} value={filters.keyword} placeholder="任务标题或执行摘要" onChange={event=>change({keyword:event.target.value})}/></label>
    {tab==='executions'&&<label>执行结果<select aria-label="筛选执行结果" value={filters.outcome} onChange={event=>change({outcome:event.target.value})}><option value="">全部结果</option>{Object.entries(executionOutcomeLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
    <label>开始日期<input aria-label="历史开始日期" type="date" value={filters.from_date} onChange={event=>change({from_date:event.target.value})}/></label>
    <label>结束日期<input aria-label="历史结束日期" type="date" value={filters.to_date} onChange={event=>change({to_date:event.target.value})}/></label>
   </div>
   <div className={s.actions}><button className={s.secondary} onClick={reset}>清空筛选</button><span className={s.muted}>日期按本地时间，包含结束日；时间筛选依据执行登记时间。</span></div>
   {taskError&&<p role="alert">任务筛选读取失败：{taskError} <button className={s.secondary} onClick={()=>setRetry(value=>value+1)}>重试任务筛选</button></p>}
  </section>
  <HistoryResults state={state} tab={tab} onRetry={()=>setRetry(value=>value+1)} onOpen={(item,anchor)=>{setScroll(document.getElementById('content')?.scrollTop??0);onOpen(item,anchor)}}/>
  <Pagination page={filters.page} pageSize={filters.page_size} pages={pages} loading={state.loading} error={state.error} onPage={page} onPageSizeChange={page_size=>change({page_size})}/>
 </div>
}
export function HistoryTaskResults({state,onRetry,onOpen}:ResultProps<TaskSearchItem>){
 return <HistoryResultList state={state} onRetry={onRetry} label="历史任务查询结果"
  countUnit="项任务" loadingText="正在查询本地任务…" emptySubject="任务"
  renderItem={item=><article key={item.id} className={s.task} data-task-id={item.id} data-history-anchor={`task-${item.id}`}>
   <div className={s.titleRow}><h2>{item.project_name} / {item.title}</h2><span className={s.tag}>{taskStatusLabels[item.status]}</span></div>
   <p className={s.muted}>{item.phase_name??'未关联阶段'}</p>
   {item.description&&<p className={s.pre}>{item.description}</p>}
   <div className={s.titleRow}><time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleString('zh-CN')}</time><button className={s.secondary} onClick={event=>onOpen(item,event.currentTarget.closest('article') as HTMLElement)}>查看完整执行链</button></div>
  </article>}/>
}
export function HistoryTaskPage({projects,onOpen,rememberScroll}:{projects:ProjectSummary[];onOpen:(item:TaskSearchItem,anchor:HTMLElement)=>void;rememberScroll?:RefObject<(()=>void)|null>}){
 const {filters,setFilters,scroll,setScroll}=useHistoryFilters('history.tasks',defaultTaskFilters)
 const [retry,setRetry]=useState(0)
 const read=useCallback(()=>window.projectHub.history.tasks(taskFiltersToQuery(filters)).then(unwrap),[filters])
 const {state,pages,change,page,reset}=useHistoryTable({filters,setFilters,initialFilters:defaultTaskFilters,scroll,setScroll,rememberScroll,read,changeFilters:changeTaskFilters,retry})
 const readPhases=useCallback(async()=>unwrap(await window.projectHub.projects.detail({project_id:filters.project_id})).phases,[filters.project_id])
 const phaseOptions=useHistoryFilterOptions(filters.project_id,retry,readPhases)
 const {items:phases,loading:phaseLoading,error:phaseError}=phaseOptions
 return <div>
  <section className={s.section} aria-label="历史任务筛选">
   <div className={h.filters}>
    <label>筛选项目<select aria-label="筛选历史项目" value={filters.project_id} onChange={event=>change({project_id:event.target.value})}><option value="">全部项目（含暂停与归档）</option>{projects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
    <label>筛选阶段<select aria-label="筛选历史阶段" value={filters.phase_id} disabled={!filters.project_id||phaseLoading||!!phaseError} onChange={event=>change({phase_id:event.target.value})}><option value="">{phaseLoading?'正在读取阶段…':filters.project_id?'全部阶段':'先选择项目'}</option>{phases.map(phase=><option key={phase.id} value={phase.id}>{phase.name}</option>)}</select></label>
    <label>任务状态<select aria-label="筛选历史任务状态" value={filters.status} onChange={event=>change({status:event.target.value as TaskStatus|''})}><option value="">全部状态</option>{Object.entries(taskStatusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>关键词<input aria-label="历史关键词" type="search" maxLength={1000} value={filters.keyword} placeholder="任务标题或描述" onChange={event=>change({keyword:event.target.value})}/></label>
   </div>
   <div className={s.actions}><button className={s.secondary} onClick={reset}>清空筛选</button><span className={s.muted}>包含无执行记录、已取消和已验收的任务。</span></div>
   {phaseError&&<p role="alert">阶段筛选读取失败：{phaseError} <button className={s.secondary} onClick={()=>setRetry(value=>value+1)}>重试阶段筛选</button></p>}
  </section>
  <HistoryTaskResults state={state} onRetry={()=>setRetry(value=>value+1)} onOpen={(item,anchor)=>{setScroll(document.getElementById('content')?.scrollTop??0);onOpen(item,anchor)}}/>
  <Pagination page={filters.page} pageSize={filters.page_size} pages={pages} loading={state.loading} error={state.error} onPage={page} onPageSizeChange={page_size=>change({page_size})}/>
 </div>
}
