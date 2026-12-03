import {useCallback,useEffect,useState} from 'react'
import type {MemoryIssue,MemoryRevision,ProjectMemory,SessionIndex} from '../../shared/memory'
import type {Project,ProjectDetail} from '../../shared/projects'
import {FormPanel,TextField} from '../projects/FormPanel'
import {useUnsavedChanges} from '../ui/UnsavedChanges'
import {usePageNavigationBlock} from '../ui/Shell'
import {ReadFeedback} from './Feedback'
import {SessionForm,SessionList} from './Sessions'
import {formatDate,idleForm,memoryResult,useLatestResource,type FormCallbacks} from './state'
import s from '../projects/workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

const fields=[['constraints','约束'],['key_directories','关键目录'],['run_entry','运行入口'],['data_location','数据位置'],['next_step','下一步']] as const
const emptyMemory={constraints:'',key_directories:'',run_entry:'',data_location:'',next_step:''}

function MemoryFields({item}:{item:ProjectMemory|null}){
 return <dl className={s.detailFacts}>{fields.map(([field,label])=><div key={field}><dt>{label}</dt><dd className={s.pre}>{item?.[field]||'未记录'}</dd></div>)}</dl>
}
export function MemorySummary({project,memory,onEdit}:{project:Project;memory:ProjectMemory|null;onEdit:()=>void}){
 return <section className={s.section} aria-label="项目记忆资料"><div className={s.titleRow}><div><h2>项目记忆</h2><p className={s.muted}>目标、技术栈和项目目录沿用项目资料；下方内容由用户手动维护。</p></div><button type="button" onClick={onEdit}>编辑项目记忆</button></div>
  <dl className={s.detailFacts}>{[['项目目标',project.goal],['技术栈',project.tech_stack],['项目目录',project.directory]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className={s.pre}>{value||'未设置'}</dd></div>)}</dl>
  <hr/>{memory?<p className={s.muted}>第 {memory.revision} 版 · 更新于 {formatDate(memory.updated_at)}</p>:<p className={s.muted}>尚未记录项目记忆。</p>}<MemoryFields item={memory}/>
 </section>
}
export function MemoryRevisionHistory({revisions}:{revisions:MemoryRevision[]}){
 return <details className={s.section} aria-label="记忆修订历史"><summary>记忆修订历史 · {revisions.length} 版</summary><p className={s.muted}>按修订时保存的原文展示。</p>
  {!revisions.length&&<p className={s.muted}>暂无修订记录。</p>}{revisions.map(item=><article key={item.revision} className={s.task}><h3>第 {item.revision} 版 · {formatDate(item.updated_at)}</h3><MemoryFields item={item}/></article>)}
 </details>
}
export function MemoryForm({projectId,item,onCancel,onSaved,onStateChange}:{projectId:string;item:ProjectMemory|null}&FormCallbacks){
 const [data,setData]=useState(()=>({...emptyMemory,...Object.fromEntries(fields.map(([field])=>[field,item?.[field]??'']))}))
 const payload={project_id:projectId,expected_revision:item?.revision??null,data}
 const draft=useFormDraft({scope:[projectId,'memory'],values:data,reference:item??null,restore:setData})
 return <FormPanel draft={draft} heading="h2" title="编辑项目记忆" guardCancel={false} onCancel={onCancel} onSaved={onSaved} onStateChange={onStateChange} payload={payload} save={async request_id=>({ok:true,value:memoryResult(await window.projectHub.memory.save({...payload,request_id}))})} label="保存项目记忆">
  <p className={s.muted}>保存会保留修订历史。发生冲突时输入会保留，请先刷新后再编辑。</p>
  {fields.map(([field,label])=><TextField key={field} label={label} value={data[field]} onChange={value=>setData(previous=>({...previous,[field]:value}))} multiline maxLength={10000}/>)}
 </FormPanel>
}
export function IssueList({issues,onEdit}:{issues:MemoryIssue[];onEdit:(item?:MemoryIssue)=>void}){
 const open=issues.filter(issue=>!issue.resolved).length
 return <section className={s.section} aria-label="项目问题"><div className={s.titleRow}><h2>问题 · {open} 项未解决</h2><button type="button" onClick={()=>onEdit()}>新增问题</button></div>
  {!issues.length&&<p className={s.muted}>暂无手动记录的问题。</p>}{issues.map(issue=><article id={`issue-${issue.id}`} tabIndex={-1} key={issue.id} className={s.task}><div className={s.titleRow}><h3>{issue.title}</h3><span className={issue.resolved?s.successTag:s.tag}>{issue.resolved?'已解决':'未解决'}</span></div><p className={s.pre}>{issue.details||'未记录详情'}</p><p className={s.muted}>第 {issue.revision} 版 · 更新于 {formatDate(issue.updated_at)}</p><button type="button" className={s.secondary} onClick={()=>onEdit(issue)}>编辑问题 / 标记解决</button></article>)}
 </section>
}
export function IssueForm({projectId,item,onCancel,onSaved,onStateChange}:{projectId:string;item?:MemoryIssue}&FormCallbacks){
 const [data,setData]=useState({title:item?.title??'',details:item?.details??'',resolved:!!item?.resolved})
 const payload={project_id:projectId,id:item?.id??null,expected_revision:item?.revision??null,data}
 const draft=useFormDraft({scope:[projectId,'issue',item?.id??'new'],values:data,reference:item??null,restore:setData})
 return <FormPanel draft={draft} heading="h2" title={item?'编辑问题':'新增问题'} guardCancel={false} onCancel={onCancel} onSaved={onSaved} onStateChange={onStateChange} payload={payload} save={request_id=>window.projectHub.memory.saveIssue({...payload,request_id})} readReceipt={request_id=>window.projectHub.receipts.read({operation:'memory.issue-save',request_id,project_id:payload.project_id})} label="保存问题">
  <TextField label="问题标题（必填）" value={data.title} onChange={title=>setData(previous=>({...previous,title}))} required maxLength={150}/>
  <TextField label="问题详情" value={data.details} onChange={details=>setData(previous=>({...previous,details}))} multiline maxLength={10000}/>
  <label className={s.check}><input type="checkbox" checked={data.resolved} onChange={event=>{const resolved=event.target.checked;setData(previous=>({...previous,resolved}))}}/> 已解决（手动确认）</label>
 </FormPanel>
}

type Editor={kind:'memory';item:ProjectMemory|null}|{kind:'issue';item?:MemoryIssue}|{kind:'session';item?:SessionIndex}
export function MemoryPage({detail,revealIssue,editMemory,onEditMemoryOpened,onUpdated}:{detail:ProjectDetail;revealIssue?:{id:string}|null;editMemory?:{edit:true}|null;onEditMemoryOpened?:()=>void;onUpdated?:()=>Promise<void>}){
 const projectId=detail.project.id
 const [editor,setEditor]=useState<Editor|null>(null),[editorVersion,setEditorVersion]=useState(0),[form,setForm]=useState(idleForm),[message,setMessage]=useState('')
 const [keyword,setKeyword]=useState(''),[search,setSearch]=useState('')
 const memoryRead=useCallback(()=>window.projectHub.memory.detail({project_id:projectId}),[projectId])
 const sessionRead=useCallback(()=>window.projectHub.memory.sessions({project_id:projectId,keyword:search}),[projectId,search])
 const memory=useLatestResource(memoryRead),sessions=useLatestResource(sessionRead)
 const leave=useUnsavedChanges(form.dirty,form.busy)
 usePageNavigationBlock(form.dirty,form.busy)
 const formState=useCallback((dirty:boolean,busy:boolean)=>setForm({dirty,busy}),[])
 function edit(next:Editor){leave.request(()=>{setEditor(next);setEditorVersion(version=>version+1);setForm(idleForm);setMessage('')})}
 function cancel(){leave.request(()=>{setEditor(null);setForm(idleForm)})}
 async function saved(){
  await onUpdated?.()
  const kind=editor?.kind
  setEditor(null);setForm(idleForm);setMessage(kind==='session'?'会话索引已保存。':kind==='issue'?'问题已保存。':'项目记忆已保存。')
  if(kind==='session')sessions.reload();else memory.reload()
 }
 function refresh(){leave.request(()=>{setEditor(null);setForm(idleForm);setMessage('');memory.reload();if(search===keyword.trim())sessions.reload();else setSearch(keyword.trim())})}
 const current=memory.data?.memory
 const wrongProject=!!current&&current.project_id!==projectId
 const [located,setLocated]=useState<typeof revealIssue>(null)
 const [openedEdit,setOpenedEdit]=useState<typeof editMemory>(null)
 // 快捷入口等待当前记忆读取成功再开完整表单，不用概览旧摘要构造保存内容。
 useEffect(()=>{
  if(!editMemory||openedEdit===editMemory||memory.loading||memory.error||wrongProject||!memory.data)return
  edit({kind:'memory',item:memory.data.memory});setOpenedEdit(editMemory);onEditMemoryOpened?.()
 },[editMemory,openedEdit,memory.loading,memory.error,wrongProject,memory.data])
 // 等原始问题加载成功后定位，摘要入口不新建或自动编辑记录。
 useEffect(()=>{
  if(!revealIssue||revealIssue===located||memory.loading||memory.error||wrongProject)return
  const frame=requestAnimationFrame(()=>{
   const target=document.getElementById(`issue-${revealIssue.id}`)
   if(target){target.scrollIntoView({block:'center'});target.focus({preventScroll:true})}
   else setMessage('未找到原问题，请刷新项目记忆后核对。')
   setLocated(revealIssue)
  })
  return()=>cancelAnimationFrame(frame)
 },[revealIssue,located,memory.loading,memory.error,wrongProject])
 return <>
  {leave.prompt}{message&&<p role="status" className={s.toast}>{message}</p>}
  <div className={s.actions}><button type="button" className={s.secondary} disabled={form.busy} onClick={refresh}>刷新记忆与会话</button></div>
  {editor?.kind==='memory'&&<MemoryForm key={editorVersion} projectId={projectId} item={editor.item} onCancel={cancel} onSaved={saved} onStateChange={formState}/>}
  {editor?.kind==='issue'&&<IssueForm key={editorVersion} projectId={projectId} item={editor.item} onCancel={cancel} onSaved={saved} onStateChange={formState}/>}
  {editor?.kind==='session'&&<SessionForm key={editorVersion} projectId={projectId} tasks={detail.tasks} item={editor.item} onCancel={cancel} onSaved={saved} onStateChange={formState}/>}
  <ReadFeedback loading={memory.loading} error={wrongProject?'记忆归属不一致，请刷新。':memory.error} label="读取项目记忆" onRetry={refresh}/>
  {!memory.loading&&!memory.error&&!wrongProject&&memory.data&&<>
   <MemorySummary project={detail.project} memory={memory.data.memory} onEdit={()=>edit({kind:'memory',item:memory.data!.memory})}/>
   <IssueList issues={memory.data.issues.filter(item=>item.project_id===projectId)} onEdit={item=>edit({kind:'issue',item})}/>
   <MemoryRevisionHistory revisions={memory.data.revisions.filter(item=>item.project_id===projectId)}/>
  </>}
  <section className={s.section} aria-label="手动会话索引"><div className={s.titleRow}><div><h2>手动会话索引</h2><p className={s.muted}>手工记录标题、Agent、摘要和原始引用，可关联本项目任务与交接快照。</p></div><button type="button" disabled={form.busy} onClick={()=>edit({kind:'session'})}>新增会话索引</button></div>
   <form onSubmit={event=>{event.preventDefault();setSearch(keyword.trim());if(search===keyword.trim())sessions.reload()}}><label>查找会话<input type="search" value={keyword} maxLength={1000} onChange={event=>setKeyword(event.target.value)}/></label><button type="submit" className={s.secondary}>搜索会话</button></form>
   <ReadFeedback loading={sessions.loading} error={sessions.error} label="读取会话索引" onRetry={sessions.reload}/>
   {!sessions.loading&&!sessions.error&&sessions.data&&<SessionList sessions={sessions.data.filter(item=>item.project_id===projectId)} tasks={detail.tasks} onEdit={item=>edit({kind:'session',item})}/>}
  </section>
 </>
}
