import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Result } from '../../shared/contracts'
import type { IdResult } from '../../shared/projects'

import s from './workspace.module.css'
import {useUnsavedChanges} from '../ui/UnsavedChanges'
import {usePageNavigationBlock} from '../ui/Shell'
import {FormDraftNotice,type FormDraftControl} from '../ui/FormDraft'
import type {DraftSubmission} from '../ui/formDraftStorage'

type SavedResult=IdResult
export type ConflictComparison={title:string;fields:{label:string;original:unknown;latest:unknown}[];apply?:()=>void}
type ConflictReader=(submittedPayload:unknown)=>Promise<ConflictComparison>
type ResultErrorCode=Extract<Result<unknown>,{ok:false}>['error']['code']
type ReviewRequest={read:()=>Promise<ConflictComparison>;draft:string;requestId:string}
type ConflictState=ReviewRequest&{comparison?:ConflictComparison;readError?:string}

function comparisonText(value:unknown):string {
  return value===null||value===undefined||value==='' ? '未记录' : typeof value==='string' ? value : (JSON.stringify(value,null,2)??String(value))
}

export class ResultError extends Error {
  constructor(readonly code:ResultErrorCode,message:string){super(message);this.name='ResultError'}
}

export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new ResultError(result.error.code,result.error.message)
  return result.value
}

export type SaveResolution<T>={kind:'saved';value:T}|{kind:'uncertain';message:string}

/** 保存响应不确定时先用原 request_id 只读查询回执；明确业务拒绝不重试。 */
export async function saveWithReceipt<T extends {id:string}>(save:()=>Promise<Result<T>>,requestId:string,readReceipt:(requestId:string)=>Promise<Result<T>>):Promise<SaveResolution<T>>{
  const probe=async(reason:string):Promise<SaveResolution<T>>=>{
    try{
      const receipt=await readReceipt(requestId)
      if(receipt.ok)return {kind:'saved',value:receipt.value}
      return {kind:'uncertain',message:`${reason} 回执查询未确认：${receipt.error.message}`}
    }catch(error){return {kind:'uncertain',message:`${reason} 回执查询失败：${error instanceof Error?error.message:String(error)}`}}
  }
  let result:Result<T>
  try{result=await save()}
  catch(error){return probe(`保存响应未确认：${error instanceof Error?error.message:String(error)}`)}
  if(result.ok)return {kind:'saved',value:result.value}
  if(result.error.code==='STORAGE_ERROR')return probe(`保存响应未确认：${result.error.message}`)
  throw new ResultError(result.error.code,result.error.message)
}
export function FormPanel({ title, onCancel, onSaved, children, payload, save, readReceipt, onConflict, label = '保存', guardCancel = true, disabled = false, onStateChange, dirtyValues, onSuccess, draft, heading:Heading='h1' }: {
  title: string; onCancel: () => void; onSaved: (id: string,requestId:string) => Promise<void>; children: ReactNode;
  payload: unknown; dirtyValues?:unknown; save: (requestId: string) => Promise<Result<SavedResult>>; readReceipt?:(requestId:string)=>Promise<Result<SavedResult>>; onConflict?:ConflictReader; label?: string; heading?:'h1'|'h2'; guardCancel?:boolean; disabled?:boolean; onStateChange?:(dirty:boolean,busy:boolean)=>void;
  /**
   * 保存成功（回执已确认）时的同步通知，早于 onSaved 里的刷新执行。
   * 区内表单用它在本区显示短反馈；整页编辑器用它交给外层统一提示。
   */
  onSuccess?:(id:string)=>void;
  draft?:FormDraftControl;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [savedPending, setSavedPending] = useState<{id:string;requestId:string}|null>(null)
  const [outcomeUnknown,setOutcomeUnknown]=useState<{requestId:string}|null>(null)
  const [conflict,setConflict]=useState<ConflictState|null>(null)
  const [copyFeedback,setCopyFeedback]=useState('')
  const editable=JSON.stringify(dirtyValues??payload,(key,value)=>key==='expected_revision'?undefined:value)
  const initial=useRef(editable)
  const dirty=editable!==initial.current
  const hasUnsaved=dirty||Boolean(savedPending||outcomeUnknown||conflict||draft?.recovery)
  const guard=useUnsavedChanges(hasUnsaved,busy)
  usePageNavigationBlock(hasUnsaved,busy)
  useEffect(()=>{onStateChange?.(hasUnsaved,busy)},[hasUnsaved,busy,onStateChange])
  const pending = useRef<{fingerprint:string;id:string;run:()=>Promise<Result<SavedResult>>;review?:ReviewRequest}|null>(null)
  const inFlight = useRef(false)
  const recoveredRequest=useRef<DraftSubmission|undefined>(undefined)

  async function readComparison(review:ReviewRequest){
    setConflict(review)
    try{setConflict({...review,comparison:await review.read()})}
    catch(error){setConflict({...review,readError:error instanceof Error?error.message:String(error)})}
  }

  async function enterConflict(error:unknown,review?:ReviewRequest){
    if(!(error instanceof ResultError)||error.code!=='CONFLICT'||!review)return false
    // 冲突是明确拒绝。丢弃原写入回调，重核前只允许查询，不能换修订号重放旧请求。
    pending.current=null
    setOutcomeUnknown(null)
    setCopyFeedback('')
    setError('提交因对象已变化而被拒绝；草稿已保留，未自动覆盖或重放。')
    await readComparison(review)
    return true
  }
  async function completeSaved(id:string,requestId:string) {
    // 回执已经确认保存，后续刷新失败只能重读，不能再进入写入重试。
    setOutcomeUnknown(null)
    // 已确认写入就清理本地草稿；后续刷新失败不能让重启后的草稿再次登记同一结果。
    draft?.clear()
    // 保存成功与后续刷新分开：先交给调用方展示短反馈，再执行可能失败的刷新。
    onSuccess?.(id)
    try {
      await onSaved(id,requestId)
      setSavedPending(null)
      setOutcomeUnknown(null)
      pending.current=null
      initial.current=editable
      setError('')
    } catch (error) {
      // 已成功响应即代表写入成立；后续只回读，不能因为刷新失败而再次保存。
      // 请求号只留在控制台便于排查，界面不展示内部 UUID。
      setSavedPending({id,requestId})
      console.warn('保存成功但回读失败', {requestId,error})
      setError(`已保存，但刷新确认失败。请使用“只重读已保存结果”，不要重复提交。${error instanceof Error?` ${error.message}`:''}`)
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current || disabled || draft?.blocked || savedPending || outcomeUnknown || conflict) return
    const fingerprint = JSON.stringify(payload)
    if (pending.current?.fingerprint !== fingerprint) {
      const id=recoveredRequest.current?.fingerprint===fingerprint?recoveredRequest.current.requestId:crypto.randomUUID()
      recoveredRequest.current=undefined
      const review=onConflict&&{
        read:()=>onConflict(payload),
        draft:JSON.stringify({request_id:id,submission:payload,form_inputs:dirtyValues},null,2),
        requestId:id,
      }
      pending.current={fingerprint,id,run:()=>save(id),review}
    }
    const current=pending.current
    draft?.beginSubmission({requestId:current.id,fingerprint:current.fingerprint})
    inFlight.current = true; setBusy(true); setError('')
    try {
      const resolution=readReceipt
        ?await saveWithReceipt(current.run,current.id,readReceipt)
        :{kind:'saved' as const,value:unwrap(await save(current.id))}
      if(resolution.kind==='saved')await completeSaved(resolution.value.id,current.id)
      else{setOutcomeUnknown({requestId:current.id});setError(resolution.message)}
    } catch (error) {
      if(error instanceof ResultError&&error.code!=='STORAGE_ERROR')draft?.rejectSubmission()
      if(!await enterConflict(error,current.review)){
        setOutcomeUnknown(null)
        setError(error instanceof Error ? error.message : '操作失败，输入已保留。')
      }
    }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function retryConflictRead(){
    if(!conflict||inFlight.current)return
    inFlight.current=true;setBusy(true)
    const {read,draft,requestId}=conflict
    try{await readComparison({read,draft,requestId})}
    finally{inFlight.current=false;setBusy(false)}
  }
  function continueAfterConflict(){
    if(!conflict?.comparison||inFlight.current)return
    conflict.comparison.apply?.()
    setConflict(null)
    setCopyFeedback('')
    setError('')
  }
  async function copyConflictDraft(){
    if(!conflict)return
    try{await navigator.clipboard.writeText(conflict.draft);setCopyFeedback('已复制冲突草稿。')}
    catch{setCopyFeedback('无法访问剪贴板；可在下方只读文本框中手动选择并复制草稿。')}
  }
  async function confirmOrRetryUnknown() {
    const current=pending.current
    if(!readReceipt||!current||inFlight.current)return
    inFlight.current=true;setBusy(true)
    try{
      let receipt:Result<SavedResult>
      try{receipt=await readReceipt(current.id)}
      catch(error){setError(`回执查询失败，原请求仍未确认。${error instanceof Error?` ${error.message}`:''}`);return}
      if(receipt.ok){await completeSaved(receipt.value.id,current.id);return}
      if(receipt.error.code!=='NOT_FOUND'){setError(`无法确认保存结果：${receipt.error.message}。输入与原请求标识已保留。`);return}
      // 仅明确未找到回执时，重放首次提交的原 payload 和原 request_id。
      const resolution=await saveWithReceipt(current.run,current.id,readReceipt)
      if(resolution.kind==='saved')await completeSaved(resolution.value.id,current.id)
      else setError(resolution.message)
    }catch(error){
      if(error instanceof ResultError&&error.code!=='STORAGE_ERROR')draft?.rejectSubmission()
      if(!await enterConflict(error,current.review)){
        setOutcomeUnknown(null);setError(error instanceof Error?error.message:'操作失败，输入已保留。')
      }
    }
    finally{inFlight.current=false;setBusy(false)}
  }
  async function rereadSaved() {
    if(!savedPending||inFlight.current)return
    inFlight.current=true;setBusy(true)
    try{await completeSaved(savedPending.id,savedPending.requestId)}
    finally{inFlight.current=false;setBusy(false)}
  }
  async function checkRecoveredSubmission(){
    const attempt=draft?.recovery?.submission
    if(!attempt||!readReceipt||inFlight.current)return
    inFlight.current=true;setBusy(true);setError('')
    try{
      const result=await readReceipt(attempt.requestId)
      if(result.ok){await completeSaved(result.value.id,attempt.requestId);return}
      if(result.error.code==='NOT_FOUND'){
        recoveredRequest.current=draft?.resolveMissing()
        setError('未查到上次请求的保存回执。可恢复输入，复核后再手动保存。')
      }else setError(`上次保存结果仍未确认：${result.error.message}。草稿继续保留。`)
    }catch{setError('上次保存回执查询失败，草稿继续保留，不会自动重试写入。')}
    finally{inFlight.current=false;setBusy(false)}
  }
  const locked=busy||Boolean(savedPending||outcomeUnknown||conflict||draft?.blocked)
  // 保存结果未确认时，取消也必须经过确认，不能绕过回执查询或已保存重读。
  function cancel(){
   if(guardCancel||savedPending||outcomeUnknown||conflict)guard.request(onCancel)
   else onCancel()
  }
  return <section className={s.editor} aria-label={title}><Heading>{title}</Heading>{guard.prompt}{draft&&<FormDraftNotice draft={draft} checking={busy} onCheck={readReceipt?()=>void checkRecoveredSubmission():undefined}/>}<form onSubmit={e => void submit(e)}><fieldset disabled={locked}>{children}</fieldset>
    {error && <p role="alert" className={s.error}>{error}</p>}
    {conflict&&<section aria-label="保存冲突重核" className={s.warning}>
      <h3>{conflict.comparison?.title??'核对最新对象'}</h3>
      <p>原请求：{conflict.requestId}。此请求不会再用于提交。</p>
      {conflict.comparison ? <>
        <dl className={s.detailFacts}>{conflict.comparison.fields.map(({label,original,latest})=><div key={label}>
          <dt>{label}</dt><dd className={s.pre}>原对象：{comparisonText(original)}<br/>最新对象：{comparisonText(latest)}</dd>
        </div>)}</dl>
        <p>确认只更新表单参考，不会提交。请按最新对象复核草稿，再手动发起新请求。</p>
      </> : conflict.readError ? <p role="alert">读取最新对象失败：{conflict.readError}</p> : <p role="status">正在读取最新对象…</p>}
      <div className={s.actions}>
        {conflict.readError&&<button type="button" disabled={busy} onClick={()=>void retryConflictRead()}>重读最新对象</button>}
        {conflict.comparison&&<button type="button" disabled={busy} onClick={continueAfterConflict}>确认已核对，继续编辑</button>}
        <button type="button" onClick={()=>void copyConflictDraft()}>复制冲突草稿</button>
      </div>
      {copyFeedback&&<p role="status">{copyFeedback}</p>}
      <details><summary>查看草稿原文</summary><label>冲突草稿原文<textarea rows={6} readOnly value={conflict.draft}/></label></details>
    </section>}
    <div className={s.actions}>{savedPending&&<button type="button" disabled={busy} onClick={()=>void rereadSaved()}>{busy?'正在重读…':'只重读已保存结果'}</button>}{outcomeUnknown&&<button type="button" disabled={busy} onClick={()=>void confirmOrRetryUnknown()}>{busy?'正在确认…':'查询或安全重试原请求'}</button>}<button type="submit" disabled={locked||disabled}>{conflict?'等待重核':busy?'正在保存…':savedPending?'已保存':outcomeUnknown?'等待确认':label}</button><button type="button" className={s.secondary} disabled={busy} onClick={cancel}>取消编辑（不保存）</button></div>
  </form></section>
}
export function TextField({ label, value, onChange, required = false, multiline = false, maxLength = 1000 }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; multiline?: boolean; maxLength?: number }) {
  return <label>{label}{multiline ? <textarea rows={3} value={value} onChange={e => onChange(e.target.value)} required={required} maxLength={maxLength} /> : <input value={value} onChange={e => onChange(e.target.value)} required={required} maxLength={maxLength} />}</label>
}
export function PriorityField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return <label>优先级<select aria-label="优先级" value={value} onChange={e => onChange(Number(e.target.value))}><option value={0}>高</option><option value={1}>中</option><option value={2}>低</option></select></label>
}
