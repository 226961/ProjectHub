import {createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {findRevisionDraftKey,formDraftKey,parseFormDraft,updateFormDraft,type DraftSubmission,type LocalFormDraft} from './formDraftStorage'
import s from '../projects/workspace.module.css'

type DraftEnvironment={databasePath:string|null;loading:boolean;error:string}
const DraftEnvironmentContext=createContext<DraftEnvironment|null>(null)

/** 每个工作区只读取一次实际数据库身份；身份不可用时停用草稿，不猜测正式库或测试库。 */
export function FormDraftProvider({children,databasePath}:{children:ReactNode;databasePath?:string}){
 const [environment,setEnvironment]=useState<DraftEnvironment>({databasePath:databasePath??null,loading:!databasePath,error:''})
 useEffect(()=>{
  if(databasePath){setEnvironment({databasePath,loading:false,error:''});return}
  let active=true
  // 桥接缺失或同步抛错也只停用草稿，不能让整个工作区渲染失败。
  void Promise.resolve().then(()=>window.projectHub.system.getStatus()).then(result=>{
   if(!result.ok)throw new Error('无法读取当前数据库身份。')
   if(!result.value.databasePath)throw new Error('当前数据库路径不可用。')
   if(active)setEnvironment({databasePath:result.value.databasePath,loading:false,error:''})
  }).catch(()=>{if(active)setEnvironment({databasePath:null,loading:false,error:'无法确认当前数据库，本地草稿自动保存不可用。请先复制保留输入。'})})
  return()=>{active=false}
 },[databasePath])
 return <DraftEnvironmentContext.Provider value={environment}>{children}</DraftEnvironmentContext.Provider>
}

export interface FormDraftControl {
 enabled:boolean
 blocked:boolean
 recovery:LocalFormDraft|null
 error:string
 /** 本地草稿读写出错且已暂停自动保存时，允许用户明确丢弃本机这份草稿后恢复自动保存。 */
 resettable:boolean
 savedAt:number|null
 restored:boolean
 referenceChanged:boolean
 restore:()=>void
 discard:()=>void
 beginSubmission:(submission:DraftSubmission)=>void
 rejectSubmission:()=>void
 resolveMissing:()=>DraftSubmission|undefined
 clear:()=>void
}

/** 将表单的原始输入保存到本机；恢复必须显式触发，不持久化回调、模型授权或任务变更确认。 */
type FormDraftOptions<T>={scope:readonly string[];values:T;restore:(values:T)=>void;reference:unknown;template?:T;legacyRevisionScope?:boolean}
export function useFormDraft<T>({scope,values,restore,reference,template:shape,legacyRevisionScope=false}:FormDraftOptions<T>):FormDraftControl {
 const environment=useContext(DraftEnvironmentContext)
 const storageKey=environment?.databasePath?formDraftKey(environment.databasePath,scope):null
 const fingerprint=JSON.stringify(values),referenceText=JSON.stringify(reference)
 const initial=useRef(fingerprint),template=useRef(shape??values)
 const current=useRef({values,fingerprint,referenceText,restore})
 current.current={values,fingerprint,referenceText,restore}
 const [loadedKey,setLoadedKey]=useState<string|null>(null)
 const [recovery,setRecovery]=useState<LocalFormDraft<T>|null>(null)
 const [error,setError]=useState(''),[savedAt,setSavedAt]=useState<number|null>(null),[restored,setRestored]=useState(false),[referenceChanged,setReferenceChanged]=useState(false)
 const recordKey=useRef<string|null>(null),lastRaw=useRef<string|null>(null),lastSignature=useRef(''),submission=useRef<DraftSubmission|undefined>(undefined),paused=useRef(false)
 const recoveryRef=useRef(recovery);recoveryRef.current=recovery

 function persist(){
  if(!storageKey||loadedKey!==storageKey||paused.current||recoveryRef.current)return
  const input=current.current
  if(input.fingerprint===initial.current&&!submission.current){
   // 改回初始值后清掉本次写下的草稿，避免下次打开把已撤回的修改当成待恢复内容。
   if(lastRaw.current!==null&&remove()){lastSignature.current='';setSavedAt(null)}
   return
  }
  const signature=JSON.stringify([input.fingerprint,input.referenceText,submission.current])
  if(lastSignature.current===signature)return
  try{
   const record:LocalFormDraft<T>={version:1,updatedAt:Date.now(),reference:input.referenceText,values:input.values,...(submission.current?{submission:submission.current}:{})}
   const raw=JSON.stringify(record)
   updateFormDraft(window.localStorage,recordKey.current??storageKey,lastRaw.current,raw)
   lastRaw.current=raw;lastSignature.current=signature;setSavedAt(record.updatedAt);setError('')
  }catch(failure){paused.current=true;setError(failure instanceof Error?failure.message:'本地草稿保存失败，请先复制保留输入。')}
 }
 const persistRef=useRef(persist);persistRef.current=persist
 /**
  * 表单在应用内卸载只会发生在保存成功或用户已确认放弃之后，此时清理本次写下的草稿；
  * 提交结果未确认、或仍有未处理的旧草稿时保留，交给下次打开核对。崩溃和强退不会触发这里。
  */
 function leave(){
  if(!storageKey||loadedKey!==storageKey||paused.current||recoveryRef.current)return
  if(submission.current){persist();return}
  if(lastRaw.current!==null)remove()
 }
 const leaveRef=useRef(leave);leaveRef.current=leave
 useEffect(()=>{
  if(!storageKey)return
  paused.current=false;lastSignature.current='';submission.current=undefined;recordKey.current=storageKey;setSavedAt(null);setError('');setRestored(false)
  try{
   // 旧上下文曾把修订放进键里；仅该入口兼容读取，后续新草稿使用稳定键。
   if(legacyRevisionScope)recordKey.current=findRevisionDraftKey(window.localStorage,storageKey)
   const raw=window.localStorage.getItem(recordKey.current);lastRaw.current=raw
   const record=raw===null?null:parseFormDraft(raw,template.current)
   recoveryRef.current=record;setRecovery(record)
   setReferenceChanged(!!record&&record.reference!==current.current.referenceText)
  }catch(failure){paused.current=true;setError(failure instanceof Error?failure.message:'本地草稿读取失败，请先复制保留输入。')}
  setLoadedKey(storageKey)
 },[storageKey])
 useEffect(()=>{persistRef.current()},[storageKey,loadedKey,fingerprint,referenceText,recovery])
 useEffect(()=>{
  if(!storageKey)return
  const flush=()=>persistRef.current()
  const hidden=()=>{if(document.visibilityState==='hidden')flush()}
  window.addEventListener('pagehide',flush);document.addEventListener('visibilitychange',hidden)
  return()=>{leaveRef.current();window.removeEventListener('pagehide',flush);document.removeEventListener('visibilitychange',hidden)}
 },[storageKey])

 function remove(){
  if(!storageKey)return true
  try{updateFormDraft(window.localStorage,recordKey.current??storageKey,lastRaw.current,null);lastRaw.current=null;recordKey.current=storageKey;return true}
  catch(failure){paused.current=true;setError(failure instanceof Error?failure.message:'本地草稿清理失败。');return false}
 }
 function clear(){
  // 先更新基线，避免保存回调卸载表单时的清理监听重新写回刚确认成功的输入。
  initial.current=current.current.fingerprint;submission.current=undefined;lastSignature.current=''
  recoveryRef.current=null;setRecovery(null);setSavedAt(null);setRestored(false)
  if(remove()){paused.current=false;setError('')}
 }
 function discard(){clear()}
 function recover(){
  const record=recoveryRef.current
  if(!record||record.submission)return
  current.current.restore(record.values)
  recoveryRef.current=null;setRecovery(null);setRestored(true)
  lastSignature.current=''
 }
 function beginSubmission(attempt:DraftSubmission){submission.current=attempt;lastSignature.current='';persistRef.current()}
 function rejectSubmission(){submission.current=undefined;lastSignature.current='';persistRef.current()}
 function resolveMissing(){
  const record=recoveryRef.current
  if(!record?.submission)return
  const attempt=record.submission
  const next={...record};delete next.submission
  try{
   if(!storageKey)return
   const raw=JSON.stringify(next)
   updateFormDraft(window.localStorage,recordKey.current??storageKey,lastRaw.current,raw);lastRaw.current=raw
   recoveryRef.current=next;setRecovery(next)
   return attempt
  }catch(failure){setError(failure instanceof Error?failure.message:'无法更新草稿提交状态。');return}
 }
 return {enabled:!!environment,blocked:!!environment?.loading||!!storageKey&&loadedKey!==storageKey||!!recovery,recovery,error:environment?.error||error,resettable:!!storageKey&&!!error&&!recovery,savedAt,restored,referenceChanged,restore:recover,discard,beginSubmission,rejectSubmission,resolveMissing,clear}
}

/** 供条件渲染的内联表单接入草稿：钩子随表单一起挂载，初始值取挂载时的内容，不把生成前的空值当基线。 */
export function WithFormDraft<T>({children,onRecoveryChange,...options}:FormDraftOptions<T>&{children:(draft:FormDraftControl)=>ReactNode;onRecoveryChange?:(hasRecovery:boolean)=>void}){
 const draft=useFormDraft(options)
 useLayoutEffect(()=>{onRecoveryChange?.(!!draft.recovery)},[draft.recovery,onRecoveryChange])
 return <>{children(draft)}</>
}

/** 恢复入口在表单禁用区外；保存中断只允许查回执，不把旧输入自动当成新的写请求。 */
export function FormDraftNotice({draft,onCheck,checking=false}:{draft:FormDraftControl;onCheck?:()=>void;checking?:boolean}){
 const [confirmDiscard,setConfirmDiscard]=useState(false)
 if(!draft.enabled)return null
 return <>
  {draft.error&&<div role="alert" className={s.warning}><p>本地草稿：{draft.error}</p>{draft.resettable&&<div className={s.actions}>{!confirmDiscard?<button type="button" className={s.secondary} onClick={()=>setConfirmDiscard(true)}>丢弃本机草稿并恢复自动保存</button>:<><button type="button" onClick={()=>{draft.discard();setConfirmDiscard(false)}}>确认丢弃本机草稿</button><button type="button" className={s.secondary} onClick={()=>setConfirmDiscard(false)}>保留草稿</button></>}</div>}</div>}
  {draft.recovery&&<section className={s.warning} aria-label="恢复本地草稿">
   <p>发现 {new Date(draft.recovery.updatedAt).toLocaleString('zh-CN')} 留下的本地草稿。恢复只填入输入，不会提交。</p>
   {draft.referenceChanged&&<p>当前对象已变化。请先对照最新记录，再恢复并逐项复核；旧执行、快照和验收不会自动转移。</p>}
   {draft.recovery.submission&&<p>上次提交结果未确认。请先查询回执或到已保存记录中核对，当前不会恢复后重复提交。</p>}
   <div className={s.actions}>
    {!draft.recovery.submission&&<button type="button" onClick={draft.restore}>{draft.referenceChanged?'已核对变化，恢复输入':'恢复草稿'}</button>}
    {draft.recovery.submission&&onCheck&&<button type="button" disabled={checking} onClick={onCheck}>{checking?'正在查询…':'查询上次保存结果'}</button>}
    {!confirmDiscard?<button type="button" className={s.secondary} disabled={checking} onClick={()=>setConfirmDiscard(true)}>丢弃本地草稿</button>:<><button type="button" disabled={checking} onClick={()=>{draft.discard();setConfirmDiscard(false)}}>确认丢弃本地草稿</button><button type="button" className={s.secondary} onClick={()=>setConfirmDiscard(false)}>保留草稿</button></>}
   </div>
   <details><summary>查看草稿原文（可手动复制）</summary><textarea aria-label="本地草稿原文" readOnly rows={6} value={JSON.stringify(draft.recovery.values,null,2)}/></details>
  </section>}
  {draft.restored&&<p role="status" className={s.notice}>已恢复本地输入。请复核后手动保存；风险确认、人工验收决定和模型外发授权需重新确认。</p>}
  {!draft.recovery&&draft.savedAt&&!draft.error&&<p role="status" className={s.muted}>本地草稿已自动保存 · {new Date(draft.savedAt).toLocaleTimeString('zh-CN')}。仅当前设备保留，不等于业务记录已保存。</p>}
 </>
}
