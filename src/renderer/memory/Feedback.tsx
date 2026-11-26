import {useRef,useState} from 'react'
import type {Result} from '../../shared/contracts'
import {memoryResult} from './state'
import s from '../projects/workspace.module.css'

export function ReadFeedback({loading,error,label,onRetry}:{loading:boolean;error:string;label:string;onRetry:()=>void}){
 if(loading)return <p role="status">正在{label}…</p>
 if(error)return <div role="alert" className={s.error}><p>{error}</p><button type="button" className={s.secondary} onClick={onRetry}>重试{label}</button></div>
 return null
}

// Copy and export each own their pending/error state, separately from saves.
export function NativeAction<T>({label,retryLabel,action,success,disabled=false}:{label:string;retryLabel:string;action:()=>Promise<Result<T>>;success:(value:T)=>string;disabled?:boolean}){
 const inFlight=useRef(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
 async function run(){
  if(inFlight.current||disabled)return
  inFlight.current=true;setBusy(true);setError('');setMessage('')
  try{setMessage(success(memoryResult(await action())))}
  catch(e){setError(e instanceof Error?e.message:'操作失败，请重试。')}
  finally{inFlight.current=false;setBusy(false)}
 }
 return <div><button type="button" className={s.secondary} disabled={disabled||busy} onClick={()=>void run()}>{busy?'正在处理…':error?retryLabel:label}</button>{error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status">{message}</p>}</div>
}
