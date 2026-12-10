import type {HistoryItem,TaskSearchItem} from '../shared/history'
import {HistoryPage} from './history/HistoryPage'
import {FlowPanel} from './lifecycle/FlowPanel'
import {InspectorWorkspace,TaskInspector,type TaskInspectorProps} from './lifecycle/TaskInspector'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {flushSync} from 'react-dom'
import {targetSection,taskAttention} from '../shared/projects'
import type {ProjectDetail,ProjectSummary,ProjectTaskAttention,ProjectOpenTarget} from '../shared/projects'
import {SystemPage} from './SystemPage'
import {EvalPage} from './EvalPage'
import {DataPage} from './DataPage'
import {Overview} from './projects/Overview'
import {ProjectView,type Editor,type ProjectSection} from './projects/ProjectView'
import type {TaskSection} from './lifecycle/TaskInspector'
import {ProjectEditor,ProjectForm} from './projects/Editors'
import {unwrap} from './projects/FormPanel'
import {Shell,viewTitles,type View} from './ui/Shell'
import {useSetViewState,ViewStateProvider} from './ui/ViewState'
import s from './projects/workspace.module.css'
import {FormDraftProvider} from './ui/FormDraft'
export function App(){return <FormDraftProvider><ViewStateProvider><Workspace/></ViewStateProvider></FormDraftProvider>}
export function projectSection(view:View):ProjectSection {
 return view==='workspace'?'workspace':view==='tasks'?'tasks':view==='requirements'?'requirements':view==='decisions'?'decisions':view==='resources'?'resources':view==='memory'?'memory':'handoff'
}
export function HistoryDetail({item,onClose}:{item:HistoryItem|TaskSearchItem;onClose:()=>void}){
 const task='title' in item
 return <FlowPanel key={item.project_id+':'+(task?'task:':'execution:')+item.id} projectId={item.project_id} taskId={task?item.id:item.task_id} initialSection="history" {...(task?{}:{targetExecutionId:item.id})} readOnly onClose={onClose}/>
}
function HistoryInspector({item,onClose,restoreFocus}:{item:HistoryItem|TaskSearchItem;onClose:()=>void;restoreFocus?:()=>void}){
 const task='title' in item
 return <TaskInspector key={item.project_id+':'+(task?'task:':'execution:')+item.id} projectId={item.project_id} taskId={task?item.id:item.task_id} title={task?item.title:item.task_title} readOnly initialSection="history" {...(task?{}:{targetExecutionId:item.id})} onClose={onClose} restoreFocus={restoreFocus}/>
}
function Workspace(){
 const [projects,setProjects]=useState<ProjectSummary[]>([]),[detail,setDetail]=useState<ProjectDetail|null>(null),[editor,setEditor]=useState<Editor|null>(null),[creating,setCreating]=useState(false),[view,setView]=useState<View>('overview'),[loading,setLoading]=useState(true),[notice,setNotice]=useState({text:'',seq:0}),[error,setError]=useState('')
 const [historyTarget,setHistoryTarget]=useState<HistoryItem|TaskSearchItem|null>(null)
 const [historyFocus,setHistoryFocus]=useState<HTMLElement|null>(null)
 const [historyAnchor,setHistoryAnchor]=useState<HTMLElement|null>(null)
 const [inspector,setInspector]=useState<TaskInspectorProps|null>(null)
 const [queuedInspector,setQueuedInspector]=useState<{projectId:string;taskId:string;attention:ProjectTaskAttention}|null>(null)
 const activeProjectId=detail?.project.id??''
 const focusRestore=useRef<(()=>void)|null>(null)
 const [readAt,setReadAt]=useState<Date>()
 const setViewState=useSetViewState()
 // 保存提示用固定浮层展示：表单常在中部，页面滚动后顶部提示看不见。
 // 用自增序号而不是字符串本身判断“新提示”，连续保存同文案也会重新计时。
 function showNotice(text:string){setNotice(old=>({text,seq:old.seq+1}))}
 function clearNotice(){setNotice(old=>old.text?{text:'',seq:old.seq+1}:old)}
 useEffect(()=>{if(!notice.text)return;const timer=setTimeout(clearNotice,4000);return()=>clearTimeout(timer)},[notice.seq])
 const latestRead=useRef(0),requested=useRef<string|undefined>(undefined),positions=useRef(new Map<string,number>()),detailRequest=useRef(0)
 const pageKey=view==='history'?(historyTarget?'history-detail:'+('title' in historyTarget?'task:':'execution:')+historyTarget.id:'history'):['overview','system','data','eval'].includes(view)?view:view+':'+(detail?.project.id??requested.current??'')
 const contentEl=()=>document.getElementById('content')
 function rememberScroll(){positions.current.set(pageKey,contentEl()?.scrollTop??0)}
 async function load(projectId?:string,quiet=false,propagateQuietError=false):Promise<void>{
  const sequence=++latestRead.current;requested.current=projectId;if(projectId)detailRequest.current=sequence;if(!quiet)setLoading(true);setError('')
  try{
   const [all,selected]=await Promise.all([window.projectHub.projects.list(),projectId?window.projectHub.projects.detail({project_id:projectId}):null])
   const list=unwrap(all),next=selected?unwrap(selected):null
   if(sequence!==latestRead.current)return
   setProjects(list)
   // 切换项目的详情读取失败时保留原项目；列表与详情不能静默指向两个项目。
   setDetail(current=>next??(projectId&&current?.project.id!==projectId?null:current))
   // 保存后同步已打开检验舱的历史，否则只能关闭重开才能看到刚登记的记录。
   if(next)setInspector(current=>current?.projectId===next.project.id?{...current,revision:next.tasks.find(task=>task.id===current.taskId)?.revision??current.revision,history:next.history}:current)
   setReadAt(new Date())
  }catch(e){if(sequence===latestRead.current){const message=e instanceof Error?e.message:'读取失败，请重试。';if(quiet){showNotice(`刷新读取失败：${message}`);if(propagateQuietError)throw e;return}setError(message)}}
  finally{if(sequence===latestRead.current&&!quiet)setLoading(false)}
 }
 useEffect(()=>{void load()},[])
 // 切回客户端窗口时自动静默刷新列表与当前项目（编辑表单、打开检验舱或查看历史详情时不打断输入），
 // 让本地 CLI 写入的记录在回到客户端后立即可见。
 const autoRefreshRef=useRef({editing:false,loading:true,hasInspector:false,view:'overview' as View,projectId:''})
 autoRefreshRef.current={editing:creating||!!editor,loading,hasInspector:!!inspector,view,projectId:detail?.project.id??''}
 useEffect(()=>{
  const onFocus=()=>{
   if(document.visibilityState!=='visible')return
   const state=autoRefreshRef.current
   if(state.editing||state.loading||state.hasInspector||state.view==='data'||state.view==='system'||state.view==='eval'||state.view==='history')return
   void load(state.view==='overview'?undefined:state.projectId||undefined,true)
  }
  window.addEventListener('focus',onFocus)
  return()=>window.removeEventListener('focus',onFocus)
 },[])
 function openProject(id:string,attention?:ProjectTaskAttention,target?:ProjectOpenTarget){
  rememberScroll();setHistoryTarget(null);setHistoryAnchor(null);setInspector(null);if(!attention)setQueuedInspector(null);clearNotice()
  if(attention){
   setViewState(id+'.taskStatus',attention)
   setViewState(id+'.taskPhase','ALL')
   setViewState(id+'.taskEntry',attention)
  }
  if(target)setViewState(id+'.recordTarget',target)
  setView(attention&&!target?'tasks':targetSection(target))
  void load(id)
 }
 function navigate(next:View){rememberScroll();setHistoryTarget(null);setHistoryAnchor(null);setInspector(null);setQueuedInspector(null);setView(next);clearNotice();if(next==='overview')void load()}
 /** 编辑器保存成功：先关闭编辑器并给出短提示，再刷新列表（刷新失败不应抹掉“已保存”）。 */
 function saved(projectId:string){setCreating(false);setEditor(null);setInspector(null);showNotice('已保存');if(view==='overview')setView('workspace');return load(projectId)}
 useLayoutEffect(()=>{
  if(loading||view==='history'&&historyTarget&&historyAnchor)return
  const frame=requestAnimationFrame(()=>contentEl()?.scrollTo({top:creating||editor?0:positions.current.get(pageKey)??0}))
  return()=>cancelAnimationFrame(frame)
 },[loading,creating,editor,pageKey,view,historyTarget,historyAnchor])
 const editing=creating||!!editor
 function openHistory(item:HistoryItem|TaskSearchItem,anchor:HTMLElement){rememberScroll();setHistoryFocus(document.activeElement instanceof HTMLElement?document.activeElement:null);setHistoryAnchor(anchor);setHistoryTarget(item);setInspector(null);clearNotice()}
 function closeHistory(){
  positions.current.set('history',contentEl()?.scrollTop??0)
  // Commit the close before TaskInspector schedules focus restoration.
  flushSync(()=>{
   setHistoryTarget(null)
   setHistoryAnchor(null)
  })
 }
 function closeInspector(){setInspector(null);focusRestore.current?.()}
 function openInspector(taskId:string,initialSection:TaskSection='requirements',initialPurpose?:TaskInspectorProps['initialPurpose']){
  const trigger=document.activeElement instanceof HTMLElement?document.activeElement:null
  focusRestore.current=()=>{if(trigger?.isConnected){trigger.focus({preventScroll:true});return}document.getElementById(`task-${taskId}`)?.focus({preventScroll:true})}
  if(!detail)return
  const task=detail.tasks.find(item=>item.id===taskId)
  if(!task){showNotice('当前项目中未找到这项任务，请刷新后重试。');return}
  const phaseName=detail.phases.find(phase=>phase.id===task.phase_id)?.name??(task.phase_id?'阶段关联失效':'未分配阶段')
  setEditor(null);setInspector({projectId:detail.project.id,taskId:task.id,title:task.title,phaseName,revision:task.revision,initialSection,initialPurpose,history:detail.history,onClose:closeInspector,restoreFocus:()=>focusRestore.current?.(),onChanged:async()=>{await load(detail.project.id,true,true)}})
 }
 // An open inspector can outlive the task revision it was opened with.
 const inspectedTask=inspector?.projectId===detail?.project.id?detail?.tasks.find(task=>task.id===inspector?.taskId):undefined
 function editInspectedTask(kind:'task'|'task-status'){
  if(!inspectedTask)return
  setInspector(null)
  setEditor({kind,item:inspectedTask})
 }
 useEffect(()=>{
  if(!queuedInspector||loading||error||detailRequest.current!==latestRead.current||!detail||queuedInspector.projectId!==detail.project.id)return
  const {taskId,attention}=queuedInspector
  const task=detail.tasks.find(item=>item.id===taskId)
  const currentReady=new Set(detail.pending_acceptance_task_ids)
  if(!task){setQueuedInspector(null);showNotice('队列目标已不存在，未打开其他任务。');return}
  const validAttention=taskAttention(task,currentReady)===attention
  if(!validAttention){setQueuedInspector(null);showNotice('任务状态已变化，未打开快捷验收入口；请重新刷新队列。');return}
  setQueuedInspector(null)
  openInspector(taskId,attention==='BLOCKED'?'requirements':'results',attention==='READY'?'acceptance':attention==='NEEDS_VERIFICATION'?'verification':undefined)
 },[queuedInspector,detail,loading,error])
 // Shell 单独呈现项目名；这里仅提供当前位置，避免项目页和历史详情重复显示。
 const breadcrumb=view==='history'
  ?historyTarget?('title' in historyTarget?`${historyTarget.title} / 任务历史`:`${historyTarget.task_title} / 执行历史`):viewTitles.history
  :creating?'注册项目':editor?(editor.kind==='flow'?'任务详情':'编辑'):view==='eval'?'模型评测面板':viewTitles[view]
 const projectReadError=error&&<div role="alert" className={s.error}>
  <h2>项目数据读取失败</h2><p>{error}</p>
  <button disabled={loading} onClick={()=>void load(requested.current,!!editor)}>重试读取</button>
 </div>
 return <Shell active={view} projectName={view==='history'?historyTarget?.project_name??null:detail?.project.name??null} projects={projects} busy={editing||loading} activeProjectId={activeProjectId} onCurrentProject={id=>openProject(id)} breadcrumb={breadcrumb} onNavigate={navigate} onProject={openProject}>
  {view==='data'?<DataPage projectReadError={projectReadError} onRestored={()=>{setProjects([]);setDetail(null);setEditor(null);setInspector(null);setCreating(false);positions.current.clear();void load()}}/>:view==='system'?<SystemPage/>:view==='eval'?<EvalPage/>:<main className={s.workspace}>
   {projectReadError}
   {notice.text&&!editing&&<p role="status" className={s.toast}>{notice.text}</p>}
   {view==='history'?<InspectorWorkspace anchor={historyTarget?historyAnchor:null} inspector={historyTarget&&<HistoryInspector item={historyTarget} onClose={closeHistory} restoreFocus={()=>historyFocus?.focus({preventScroll:true})}/>}><HistoryPage projects={projects} onOpen={openHistory}/></InspectorWorkspace>:loading?<div className={s.loading} role="status">正在读取本地项目数据…</div>:creating?<ProjectForm onCancel={()=>setCreating(false)} onSaved={saved}/>:editor&&detail?<ProjectEditor editor={editor} detail={detail} onCancel={()=>setEditor(null)} onUpdated={()=>load(detail.project.id,true)} onSaved={()=>saved(detail.project.id)}/>:error?null:detail&&view!=='overview'?<InspectorWorkspace inspector={inspector&&<TaskInspector {...inspector} onEditTask={inspectedTask?()=>editInspectedTask('task'):undefined} onChangeStatus={inspectedTask?()=>editInspectedTask('task-status'):undefined}/>}><ProjectView key={detail.project.id} detail={detail} readAt={readAt} showProjectNav={false} section={projectSection(view)} onSection={navigate} onUpdated={()=>load(detail.project.id,true)} onRefresh={()=>{rememberScroll();void load(detail.project.id)}} onEdit={next=>{rememberScroll();clearNotice();if(next.kind==='flow')openInspector(next.item.id,next.section??'requirements',next.purpose);else setEditor(next)}}/></InspectorWorkspace>:<Overview projects={projects} readAt={readAt} onOpen={openProject} onOpenQueueTask={(projectId,taskId,attention)=>{setQueuedInspector({projectId,taskId,attention});openProject(projectId,attention)}} onRefresh={()=>{rememberScroll();void load()}} onCreate={()=>{rememberScroll();clearNotice();setCreating(true)}}/>}
  </main>}
 </Shell>
}
