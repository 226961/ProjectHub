import {useRef,useState,type ReactNode} from 'react'
import type {GitHistory} from '../../shared/data'
import type {Execution,FileFingerprint,FileSample,FlowDetail,GitCapture,GitComparison,GitObservation,ReviewDecision,Verification} from '../../shared/lifecycle'
import {TextField,unwrap} from '../projects/FormPanel'
import {VerificationLink} from './ExecutionEvidence'
import s from '../projects/workspace.module.css'

const captureLabels:Record<string,string>={OK:'已采集',DETACHED:'已采集（分离 HEAD）',NO_COMMITS:'仓库暂无提交',UNBOUND:'未关联目录',PATH_MISSING:'目录不可访问',UNAVAILABLE:'Git 不可用',NOT_REPOSITORY:'不是 Git 仓库',ERROR:'读取失败'}
const fileLabels:Record<string,string>={OK:'已采集',MISSING:'文件不存在',UNREADABLE:'不可读取',TOO_LARGE:'超过 64 MiB',CHANGED_DURING_READ:'读取期间发生变化',DIRECTORY_CHANGED:'项目目录已变化，请重新选择文件采集'}
const reviewLabels:Record<ReviewDecision,string>={UNRELATED:'与本次验证无关',NEEDS_REVERIFY:'需重新验证'}
const relationLabels={DUPLICATE:'人工标注重复',SUPPLEMENT:'人工标注补充'} as const
const checkLabels={CHANGED:'文件指纹或元数据发生变化',UNCHANGED:'本次复核未检测到变化',UNAVAILABLE:'当前无法读取，不能判断',NO_BASELINE:'此前未成功采集，不能比较'} as const

/** 保存后的刷新独立重试；响应不明时，同样的操作沿用原 request_id。 */
function useEvidenceAction(refresh?:()=>Promise<void>){
 const active=useRef(false),pending=useRef<{key:string;id:string}|null>(null)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[refreshPending,setRefreshPending]=useState(false)
 async function run(fn:()=>Promise<void>){
  if(active.current)return
  active.current=true;setBusy(true);setError('');setMessage('')
  try{await fn()}catch(error){setError(error instanceof Error?error.message:String(error))}
  finally{active.current=false;setBusy(false)}
 }
 function save(key:unknown,fn:(id:string)=>Promise<boolean>,text:string){
  if(refreshPending)return
  void run(async()=>{
   const fingerprint=JSON.stringify(key)
   if(pending.current?.key!==fingerprint)pending.current={key:fingerprint,id:crypto.randomUUID()}
   if(!await fn(pending.current.id)){pending.current=null;return}
   pending.current=null;setMessage(text)
   try{await refresh?.()}catch(error){setRefreshPending(true);throw new Error(`已保存，但读取失败，请只重读。${error instanceof Error?` ${error.message}`:''}`)}
  })
 }
 const feedback=<>{error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status" className={s.notice}>{message}</p>}{refreshPending&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await refresh?.();setRefreshPending(false);setMessage('已重读保存的证据。')})}>只重读已保存证据</button>}</>
 return {busy,blocked:busy||refreshPending,run,save,feedback}
}

/** 历史从已保存快照读取；没有快照时不以当前 Git 状态代填。 */
function Capture({record,label}:{record?:GitCapture;label:string}){
 if(!record)return <p className={s.muted}>{label}：未记录。</p>
 let files:{path:string;old_path?:string;status:string}[]=[],truncated=false
 try{const list:unknown=JSON.parse(record.files_json);if(Array.isArray(list))files=list;truncated=JSON.parse(record.summary_json).truncated===true}catch{/* 旧/异常字段只显示保存的基础状态。 */}
 return <details className={s.evidenceCard}><summary>{label}：{captureLabels[record.repository_kind]??'状态未知'} · {record.checked_at}</summary>
  <p className={s.pre}>分支：{record.branch??'未记录'} · 提交：{record.commit_hash??'未记录'} · 工作区：{record.dirty===null?'未知':record.dirty?'有变化':'未发现变化'}</p>
  <p>{record.message}</p>{truncated&&<p className={s.warning}>变化清单不完整。</p>}
  {files.length>0&&<ul>{files.map((file,index)=><li key={index}><span className={s.path}>{file.old_path?`${file.old_path} → `:''}{file.path}</span> · {file.status}</li>)}</ul>}
 </details>
}

export function GitBaseline({flow,disabled,onChanged}:{flow:FlowDetail;disabled:boolean;onChanged:()=>Promise<void>}){
 const action=useEvidenceAction(onChanged)
 const task=flow.task,record=flow.git_evidence?.find(item=>item.capture_kind==='BEFORE_EXECUTION'&&item.work_epoch===task.work_epoch)
 const input={project_id:task.project_id,task_id:task.id,expected_revision:task.revision}
 return <section className={s.section} aria-label="执行前 Git 状态"><h2>执行前 Git 状态</h2>
  <p className={s.muted}>开始工作前手动记录当前轮次的基线。未记录不补采；无法读取 Git 不影响结果登记。</p>
  <Capture record={record} label="当前轮次最近的执行前记录"/>
  {!['DEFERRED','CANCELLED','ACCEPTED'].includes(task.status)&&<button type="button" className={s.secondary} disabled={disabled||action.blocked} onClick={()=>action.save(input,async request_id=>Boolean(unwrap(await window.projectHub.flow.saveGitBaseline({...input,request_id}))),'已记录当前轮次的执行前 Git 状态。')}>记录执行前状态</button>}
  {action.feedback}
 </section>
}

/** 执行历史展示前后两份原始观察，并按需比较可重建的已提交内容。 */
export function ExecutionGit({flow,execution,readOnly,onChanged}:{flow:FlowDetail;execution:Execution;readOnly:boolean;onChanged:()=>Promise<void>}){
 const action=useEvidenceAction(onChanged)
 const [comparison,setComparison]=useState<GitComparison|null>(null),[history,setHistory]=useState<GitHistory|null>(null)
 const [chosen,setChosen]=useState(''),[note,setNote]=useState('')
 const key={project_id:execution.project_id,task_id:execution.task_id,execution_id:execution.id}
 const after=flow.git_evidence?.find(item=>item.capture_kind==='EXECUTION'&&item.execution_id===execution.id)
 const before=flow.git_evidence?.find(item=>item.id===after?.baseline_snapshot_id)
 const links=flow.execution_commits?.filter(item=>item.execution_id===execution.id)??[]
 function load(before?:string){void action.run(async()=>{setChosen('');setHistory(unwrap(await window.projectHub.data.gitHistory({project_id:key.project_id,page_size:20,...(before?{before}:{})})))})}
 return <section aria-label="执行 Git 证据"><h3>执行 Git 证据</h3><Capture label="执行前 Git 状态" record={before}/><Capture label="登记执行时 Git 状态" record={after}/>
  <button type="button" className={s.secondary} disabled={action.busy} onClick={()=>void action.run(async()=>setComparison(unwrap(await window.projectHub.flow.compareGit(key))))}>比较前后已提交变化</button>
  {comparison&&<><p>{comparison.message}</p>{comparison.diff&&<details><summary>{comparison.diff.stats.files} 个文件 · +{comparison.diff.stats.insertions} / −{comparison.diff.stats.deletions}</summary>
   {comparison.diff.truncated&&<p>仅展示前 1000 项。</p>}<ul>{comparison.diff.files.map((file,index)=><li key={index}>{file.path} · {file.binary?'二进制':`+${file.insertions} / −${file.deletions}`}</li>)}</ul></details>}</>}
  <h4>已关联提交</h4>{links.length?<ul>{links.map(link=><li key={link.id}><code>{link.commit_hash}</code> · {link.linked_at}{link.note&&<p className={s.pre}>{link.note}</p>}</li>)}</ul>:<p>未关联提交。</p>}
  {!readOnly&&<div className={s.evidenceCard}><button type="button" className={s.secondary} disabled={action.busy} onClick={()=>load()}>{history?'返回提交首页':'从项目仓库选择提交'}</button>
   {history&&<><p>{history.message}</p>{history.commits?.length?<><label>关联提交<select value={chosen} disabled={action.busy} onChange={event=>setChosen(event.target.value)}><option value="">请选择实际提交</option>{history.commits.map(commit=><option key={commit.id} value={commit.id} disabled={links.some(link=>link.commit_hash===commit.id)}>{commit.short_id} · {commit.summary}</option>)}</select></label>
    <TextField label="提交关系说明（可选）" value={note} onChange={setNote} maxLength={2000}/>
    <button type="button" disabled={!chosen||action.blocked} onClick={()=>action.save([chosen,note],async request_id=>Boolean(unwrap(await window.projectHub.flow.linkCommit({...key,request_id,commit_hash:chosen,note}))),'提交关系已保存。')}>保存提交关系</button></>:null}
    {history.next_cursor&&<button type="button" className={s.secondary} disabled={action.busy} onClick={()=>load(history.next_cursor!)}>读取下一页提交</button>}</>}
  </div>}{action.feedback}
 </section>
}

function Sample({sample}:{sample:FileSample}){
 return <p className={s.pre}>{fileLabels[sample.status]??'未采集'} · {sample.checked_at}{sample.sha256&&<><br/>SHA-256：<code>{sample.sha256}</code><br/>{sample.size_bytes} 字节 · 修改时间 {sample.modified_at}</>}</p>
}

/** 原指纹和复核结果分开显示，复核不会覆盖已保存的 SHA-256。 */
function Fingerprint({record,projectId,taskId}:{record:FileFingerprint;projectId:string;taskId:string}){
 const action=useEvidenceAction()
 const [result,setResult]=useState<{kind:keyof typeof checkLabels;current:FileSample}|null>(null)
 return <details className={s.evidenceCard}><summary>{record.relative_path} · {fileLabels[record.status]??'未知'}</summary><Sample sample={record}/>
  <button type="button" className={s.secondary} disabled={action.busy} onClick={()=>void action.run(async()=>setResult(unwrap(await window.projectHub.flow.recheckFingerprint({project_id:projectId,task_id:taskId,fingerprint_id:record.id}))))}>复核此文件</button>
  {result&&<><p role="status">{checkLabels[result.kind]}</p><Sample sample={result.current}/></>}{action.feedback}
 </details>
}

export function VerificationGit({flow,execution,record,proofs,readOnly,onChanged}:{flow:FlowDetail;execution:Execution;record:Verification;proofs:Verification[];readOnly:boolean;onChanged:()=>Promise<void>}){
 const action=useEvidenceAction(onChanged)
 const [related,setRelated]=useState(''),[relation,setRelation]=useState<keyof typeof relationLabels>('SUPPLEMENT'),[note,setNote]=useState('')
 const [observation,setObservation]=useState<GitObservation|null>(null),[decision,setDecision]=useState<ReviewDecision>('UNRELATED'),[reason,setReason]=useState('')
 const key={project_id:execution.project_id,task_id:execution.task_id,verification_id:record.id}
 const fingerprints=flow.file_fingerprints?.filter(item=>item.verification_id===record.id)??[]
 const relations=flow.verification_relations?.filter(item=>item.verification_id===record.id||item.related_verification_id===record.id)??[]
 const alternatives=proofs.filter(item=>item.id!==record.id)
 const token=observation?.token
 let review:ReactNode=null
 if(observation){
  review=<><p role="status">{observation.message}</p><p className={s.pre}>当前分支 {observation.current.branch??'未知'} · 提交 {observation.current.commit??'未知'} · {observation.current.checked_at}</p>
   {observation.current.files.length>0&&<details><summary>当前工作区文件状态 · {observation.current.summary.files} 项</summary><ul>{observation.current.files.map((file,index)=><li key={index}>{file.path} · {file.status}</li>)}</ul></details>}
   {observation.reviewed?<p>此变化已复核：{reviewLabels[observation.reviewed.decision]} · {observation.reviewed.note} · {observation.reviewed.created_at}</p>:token&&!readOnly&&<>
    <label>变化复核结论<select value={decision} onChange={event=>setDecision(event.target.value as ReviewDecision)}>{Object.entries(reviewLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <TextField label="变化复核原因（必填）" value={reason} onChange={setReason} multiline maxLength={2000}/>
    <button type="button" disabled={!reason.trim()||action.blocked} onClick={()=>action.save([token,decision,reason],async request_id=>{const reviewed=unwrap(await window.projectHub.flow.reviewGit({...key,request_id,observation_token:token,decision,note:reason}));setObservation(previous=>previous?{...previous,reviewed}:null);return true},'复核判断已保存；不会修改原验证或任务状态。')}>保存人工复核判断</button>
   </>}
  </>
 }
 return <div className={s.evidenceReferences}>
  <Capture label="登记验证时 Git 状态" record={flow.git_evidence?.find(item=>item.verification_id===record.id)}/>
  <button type="button" className={s.secondary} disabled={action.busy} onClick={()=>void action.run(async()=>{setObservation(null);setReason('');setObservation(unwrap(await window.projectHub.flow.observeGit(key)))})}>检查当前 Git 是否变化</button>{review}
  <h4>验证关系注记</h4>{relations.length>0&&<ul>{relations.map(item=>{const outgoing=item.verification_id===record.id,other=outgoing?item.related_verification_id:item.verification_id;return <li key={item.id}>{outgoing?'由本验证指向':'由其他验证指向本条'} · <VerificationLink record={proofs.find(proof=>proof.id===other)!}/> · {relationLabels[item.relation_kind]} · {item.note} · {item.created_at}</li>})}</ul>}
  {!readOnly&&alternatives.length>0&&<details><summary>追加重复／补充注记</summary><p>注记仅说明历史关系，不改变验证和验收判定。</p>
   <label>同执行的关联验证<select value={related} onChange={event=>setRelated(event.target.value)}><option value="">请选择</option>{alternatives.map(item=><option key={item.id} value={item.id}>{item.scope} · {item.created_at} · {item.id.slice(0,8)}</option>)}</select></label>
   <label>验证关系<select value={relation} onChange={event=>setRelation(event.target.value as keyof typeof relationLabels)}>{Object.entries(relationLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <TextField label="关系说明（必填）" value={note} onChange={setNote} multiline maxLength={2000}/>
   <button type="button" disabled={!related||!note.trim()||action.blocked} onClick={()=>action.save([related,relation,note],async request_id=>{unwrap(await window.projectHub.flow.relateVerification({...key,request_id,execution_id:execution.id,related_verification_id:related,relation_kind:relation,note}));setRelated('');setNote('');return true},'验证关系注记已保存。')}>保存验证关系注记</button>
  </details>}
  <h4>关键文件指纹</h4>{!fingerprints.length&&<p>未采集文件指纹。</p>}
  {fingerprints.map(item=><Fingerprint key={item.id} record={item} projectId={key.project_id} taskId={key.task_id}/>)}
  {!readOnly&&<button type="button" className={s.secondary} disabled={action.blocked} onClick={()=>action.save(key,async request_id=>Boolean(unwrap(await window.projectHub.flow.pickFingerprint({...key,request_id}))),'已保存所选文件的采集结果。')}>选择项目内文件并保存指纹</button>}
  {action.feedback}
 </div>
}
