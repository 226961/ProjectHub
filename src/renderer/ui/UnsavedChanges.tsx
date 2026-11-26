import {useEffect,useState} from 'react'
import s from '../projects/workspace.module.css'
export function useUnsavedChanges(dirty:boolean,busy=false){
 const [pending,setPending]=useState<(()=>void)|null>(null)
 useEffect(()=>{if(!dirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn)},[dirty])
 function request(action:()=>void){if(busy)return;if(dirty)setPending(()=>action);else action()}
 const prompt=pending?<div role="alert" className={s.warning}><p>有未保存的输入。放弃后无法恢复，是否继续？</p><div className={s.actions}><button type="button" disabled={busy} onClick={()=>setPending(null)}>继续编辑</button><button type="button" className={s.secondary} disabled={busy} onClick={()=>{const action=pending;setPending(null);action()}}>放弃未保存内容</button></div></div>:null
 return {request,prompt}
}
