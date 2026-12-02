import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {emptyRetrievedContextItem,type ContextDraft,type ContextSnapshot,type RetrievedContextItem,type SessionIndex} from '../../shared/memory'
import {FormPanel} from '../projects/FormPanel'
import {useFormDraft} from '../ui/FormDraft'
import {RecordExports} from '../projects/TransferPanel'
import {useUnsavedChanges} from '../ui/UnsavedChanges'
import {usePageNavigationBlock} from '../ui/Shell'
import {NativeAction,ReadFeedback} from './Feedback'
import {formatDate,idleForm,memoryResult,useLatestResource,type FormCallbacks} from './state'
import s from '../projects/workspace.module.css'
import styles from './ContextPage.module.css'
import {ContextRetrieval} from './ContextRetrieval'

export interface ContextOverview {
 phaseName?:string|null
 nextStep?:string|null
 focusTitle?:string|null
 onOpenFocus?:()=>void
}

export function ContextContent({content,heading='后端原文草稿'}:{content:ContextDraft;heading?:string}){
 return <><dl className={styles.contextFacts}><div><dt>生成时间</dt><dd><time dateTime={content.generated_at}>{formatDate(content.generated_at)}</time></dd></div><div><dt>来源修订</dt><dd>{content.source_revision}</dd></div></dl>
  <h3 className={styles.draftHeading}>{heading}</h3><pre className={styles.raw} tabIndex={0} role="region" aria-label={heading}>{content.body}</pre>
  <details className={styles.sources}><summary>来源引用 · {content.source_refs.length} 项</summary>{content.source_refs.length?<ul>{content.source_refs.map((reference,index)=><li key={index}>{reference}</li>)}</ul>:<p className={s.muted}>未记录来源。</p>}</details>
 </>
}

export function ContextConfirmation({projectId,draft,retrieved=[],onRetrieved,onCancel,onSaved,onStateChange}:{projectId:string;draft:ContextDraft;retrieved?:RetrievedContextItem[];onRetrieved?:(items:RetrievedContextItem[])=>void}&FormCallbacks){
 const [confirmed,setConfirmed]=useState(false)
 const localDraft=useFormDraft({scope:[projectId,'context-confirmation'],legacyRevisionScope:true,values:{retrieved},template:{retrieved:[emptyRetrievedContextItem()]},reference:{generated_at:draft.generated_at,source_revision:draft.source_revision},restore:input=>{setConfirmed(false);onRetrieved?.(input.retrieved)}})
 const payload={project_id:projectId,expected_revision:draft.source_revision,draft}
 return <FormPanel draft={localDraft} heading="h2" title="确认并保存上下文快照" guardCancel={false} onCancel={onCancel} onSaved={onSaved} onStateChange={onStateChange} disabled={!confirmed} dirtyValues={{confirmed,retrieved}} payload={payload} save={request_id=>window.projectHub.context.save({...payload,request_id})} readReceipt={request_id=>window.projectHub.receipts.read({operation:'context.save',request_id,project_id:projectId})} label="确认并保存上下文快照">
  <label className={s.check}><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> 我已核对正文、事实与建议、生成时间及来源，同意保存此快照。</label>
  <p className={s.muted}>保存后可原样查看、复制和导出；若资料已变化，请重新生成并核对。</p>
 </FormPanel>
}

export function ContextSaveFeedback({message}:{message:string}){
 return message?<p role="status" className={s.notice}>{message}</p>:null
}

export function ContextHistory({snapshots,selectedId,onOpen}:{snapshots:ContextSnapshot[];selectedId:string|null;onOpen:(id:string)=>void}){
 return <section className={`${s.section} ${styles.history}`} aria-label="上下文快照历史"><h2>快照历史 · {snapshots.length}</h2>
  {!snapshots.length&&<p className={s.muted}>暂无已保存的上下文快照。</p>}{snapshots.map(snapshot=><article className={s.task} key={snapshot.id}><div className={s.titleRow}><h3>{formatDate(snapshot.generated_at)} · {snapshot.id.slice(0,8)}</h3><button type="button" className={s.secondary} aria-pressed={selectedId===snapshot.id} onClick={()=>onOpen(snapshot.id)}>查看原文</button></div><p className={s.muted}>保存于 {formatDate(snapshot.created_at)} · 来源 {snapshot.source_refs.length} 项</p></article>)}
 </section>
}

export function ContextSnapshotView({snapshot}:{snapshot:ContextSnapshot}){
 const key={project_id:snapshot.project_id,snapshot_id:snapshot.id}
 return <section className={`${s.section} ${styles.snapshot}`} aria-label="已保存上下文原文"><h2>已保存上下文原文</h2><p className={s.muted}>快照 {snapshot.id} · 保存于 {formatDate(snapshot.created_at)}</p><ContextContent content={snapshot} heading="已保存原文"/>
  <div className={s.actions}><NativeAction label="复制 Markdown" retryLabel="重试复制 Markdown" action={()=>window.projectHub.context.copy(key)} success={()=>'Markdown 已复制。'}/><RecordExports project={snapshot.project_id} record={snapshot.id} purpose="CONTEXT"/></div>
 </section>
}

function latestSession(sessions:SessionIndex[]|null,projectId:string):SessionIndex|null{
 const owned=sessions?.filter(item=>item.project_id===projectId)??[]
 return owned.slice().sort((left,right)=>right.updated_at.localeCompare(left.updated_at))[0]??null
}

export function ContextResume({projectId,overview,sessions,sessionLoading,sessionError,onRetry}:{projectId:string;overview?:ContextOverview;sessions:SessionIndex[]|null;sessionLoading:boolean;sessionError:string;onRetry:()=>void}){
 const session=useMemo(()=>latestSession(sessions,projectId),[projectId,sessions])
 return <section className={styles.panel} aria-label="上次停点与当前主线"><div className={styles.panelHeader}><div><h2>上次停点／当前主线与下一步</h2><p>停点只采用当前项目已有会话索引；下一步和关注任务分别来自各自来源。</p></div></div>
  <div className={styles.stopPoint}>
   <div className={styles.stopPointBlock}><h3>上次停点</h3>{sessionLoading?<p role="status">正在读取当前项目会话索引…</p>:sessionError?<><p className={styles.missing}>当前项目会话索引读取失败，无法确认上次停点：{sessionError}</p><button type="button" className={s.secondary} onClick={onRetry}>重试读取会话索引</button></>:session?<><p className={styles.sessionMeta}><span>{session.title}</span><span>更新于 {formatDate(session.updated_at)}</span>{session.agent&&<span>Agent：{session.agent}</span>}</p><p>{session.summary||'该会话索引未记录摘要。'}</p>{session.reference&&<details className={styles.sessionReference}><summary>查看已存原始引用</summary><pre tabIndex={0} role="region" aria-label="会话原始引用">{session.reference}</pre></details>}</>:<p className={styles.missing}>当前项目没有可用的会话索引，无法证明上次停点；以下草稿仍可独立核对。</p>}</div>
   <div className={styles.stopPointBlock}><h3>当前主线与下一步</h3><dl><div><dt>当前阶段</dt><dd>{overview?.phaseName||'未提供当前阶段'}</dd></div><div><dt>下一步</dt><dd>{overview?.nextStep||'未提供下一步；请以项目记忆或后端草稿为准。'}</dd></div></dl></div>
   <div className={styles.stopPointBlock}><h3>关注任务</h3><p>{overview?.focusTitle||'未提供关注任务，未将下一步误当作任务。'}</p>{overview?.focusTitle&&overview.onOpenFocus&&<button type="button" className={`${s.secondary} ${styles.focusAction}`} onClick={overview.onOpenFocus}>打开关注任务</button>}</div>
  </div>
 </section>
}

export function ContextPage({projectId,onUpdated,overview,refreshToken}:{projectId:string;onUpdated?:()=>Promise<void>;overview?:ContextOverview;refreshToken?:string|number}){
 const [form,setForm]=useState(idleForm),[selectedId,setSelectedId]=useState<string|null>(null),[savedId,setSavedId]=useState<string|null>(null),[dismissed,setDismissed]=useState(false),[message,setMessage]=useState(''),[retrieved,setRetrieved]=useState<RetrievedContextItem[]>([])
 const draftRead=useCallback(()=>window.projectHub.context.draft({project_id:projectId}),[projectId])
 const listRead=useCallback(()=>window.projectHub.context.list({project_id:projectId}),[projectId])
 const sessionRead=useCallback(()=>window.projectHub.memory.sessions({project_id:projectId,keyword:''}),[projectId])
 const snapshotRead=useCallback(async()=>{
  if(!selectedId)return {ok:true as const,value:null}
  const snapshot=memoryResult(await window.projectHub.context.detail({project_id:projectId,snapshot_id:selectedId}))
  if(snapshot.project_id!==projectId||snapshot.id!==selectedId)throw new Error('快照归属不一致，请重新选择。')
  return {ok:true as const,value:snapshot}
 },[projectId,selectedId])
 const draft=useLatestResource(draftRead),history=useLatestResource(listRead),sessions=useLatestResource(sessionRead),original=useLatestResource(snapshotRead)
 const leave=useUnsavedChanges(form.dirty,form.busy)
 usePageNavigationBlock(form.dirty,form.busy)
 const contextDraft=useMemo(()=>{
  if(!draft.data||!retrieved.length)return draft.data
  const section=`\n\n## 检索关联历史\n${retrieved.map(item=>`- ${item.title}（${item.source_type}:${item.source_id}）\n${item.content}`).join('\n\n')}\n`
  if(draft.data.body.length+section.length>150000)return draft.data
  return {...draft.data,body:draft.data.body+section,source_refs:Array.from(new Set([...draft.data.source_refs,...retrieved.map(item=>`${item.source_type}:${item.source_id}`)]))}
 },[draft.data,retrieved])
 const formState=useCallback((dirty:boolean,busy:boolean)=>setForm({dirty,busy}),[])
 // 同页上方记忆/问题/会话保存后 refreshToken 变化：在用户尚未勾选确认且空闲时自动同步停点与恢复草稿。
 const lastToken=useRef(refreshToken)
 useEffect(()=>{
  if(refreshToken===undefined||refreshToken===lastToken.current)return
  lastToken.current=refreshToken
  if(form.dirty||form.busy)return
  setSavedId(null);setDismissed(false)
  sessions.reload()
  draft.reload()
 },[refreshToken,form.dirty,form.busy])
 function regenerate(){leave.request(()=>{setForm(idleForm);setSavedId(null);setDismissed(false);setMessage('');setRetrieved([]);draft.reload()})}
 function cancel(){leave.request(()=>{setForm(idleForm);setDismissed(true);setRetrieved([])})}
 async function saved(id:string){
  await onUpdated?.()
  setSavedId(id);setSelectedId(id);setForm(idleForm);setRetrieved([]);setMessage('上下文快照已保存，正文与来源保持不变。');history.reload()
 }
 return <>
  {leave.prompt}
  <section className={s.section} aria-label="上下文恢复"><div className={s.titleRow}><div><h2>上下文恢复</h2><p className={s.muted}>核对恢复正文中的事实、规则建议和未确认信息，再保存本次上下文。</p></div><button type="button" className={s.secondary} disabled={draft.loading||form.busy} onClick={regenerate}>重新生成恢复草稿</button></div>
   <div className={styles.layout}>
    <ContextResume projectId={projectId} overview={overview} sessions={sessions.data} sessionLoading={sessions.loading} sessionError={sessions.error} onRetry={sessions.reload}/>
    <section className={styles.panel} aria-label="后端原文草稿"><div className={styles.panelHeader}><div><h2>后端原文草稿</h2><p>以下内容完整来自后端生成结果；来源仅展开核对，不在前端裁剪或改写。</p></div></div><ReadFeedback loading={draft.loading} error={draft.error} label="生成恢复草稿" onRetry={regenerate}/>{!draft.loading&&!draft.error&&contextDraft&&<ContextContent content={contextDraft}/>}</section>
   </div>
   <ContextRetrieval projectId={projectId} onInsert={item=>setRetrieved(previous=>previous.some(entry=>entry.source_type===item.source_type&&entry.source_id===item.source_id)?previous:[...previous,item])}/>
   {retrieved.length>0&&<p className={s.muted}>已将 {retrieved.length} 条历史片段追加到草稿，可在下方核对后保存。</p>}
  </section>
  <ContextSaveFeedback message={message}/>
  {!draft.loading&&!draft.error&&contextDraft&&!savedId&&!dismissed&&<ContextConfirmation key={`${projectId}:${draft.attempt}`} projectId={projectId} draft={contextDraft} retrieved={retrieved} onRetrieved={setRetrieved} onCancel={cancel} onSaved={saved} onStateChange={formState}/>}
  {dismissed&&<p className={s.muted}>已取消确认，可重新生成恢复草稿。</p>}
  <details className={s.section} aria-label="历史快照">
   <summary>历史快照{history.data?` · ${history.data.filter(snapshot=>snapshot.project_id===projectId).length}`:''}（展开查看与核对原文）</summary>
   <div className={s.actions}><button type="button" className={s.secondary} disabled={history.loading} onClick={history.reload}>刷新快照历史</button></div>
   <ReadFeedback loading={history.loading} error={history.error} label="读取快照历史" onRetry={history.reload}/>
   {!history.loading&&!history.error&&history.data&&<ContextHistory snapshots={history.data.filter(snapshot=>snapshot.project_id===projectId)} selectedId={selectedId} onOpen={setSelectedId}/>}
   {selectedId&&<><ReadFeedback loading={original.loading} error={original.error} label="读取快照原文" onRetry={original.reload}/>{!original.loading&&!original.error&&original.data&&<ContextSnapshotView key={original.data.id} snapshot={original.data}/>}</>}
  </details>
 </>
}
