import {useRef,useState,type ReactNode} from 'react'
import type {Acceptance,Execution,Verification} from '../../shared/lifecycle'
import {unwrap} from '../projects/FormPanel'
import s from '../projects/workspace.module.css'

const methodNames:Record<string,string>={TEST:'测试',BUILD:'构建',MANUAL:'人工检查'}
export function VerificationLink({record}:{record:Verification}){
 const target='verification-'+record.id
 return <a href={'#'+target} onClick={event=>{event.preventDefault();const element=document.getElementById(target);element?.focus({preventScroll:true});element?.scrollIntoView({block:'center'})}}>{record.scope} · {methodNames[record.method]??record.method} · {record.passed?'通过':'失败'} · {record.created_at}</a>
}

function SavedReferences({execution,record}:{execution:Execution;record:Verification}){
 const [status,setStatus]=useState<'idle'|'copying'|'copied'|'error'>('idle'),[error,setError]=useState('')
 const pending=useRef(false)
 async function copy(){
  if(pending.current)return
  pending.current=true;setStatus('copying');setError('')
  try{
   unwrap(await window.projectHub.flow.copyReferences({project_id:execution.project_id,task_id:execution.task_id,execution_id:execution.id,verification_id:record.id}))
   setStatus('copied')
  }catch(e){setError(String(e));setStatus('error')}
  finally{pending.current=false}
 }
 return <div className={s.evidenceReferences}>
  <strong>证据引用</strong>
  {record.references!==''&&<pre>{record.references}</pre>}
  {record.references.trim()?<>
   <button className={s.secondary} disabled={status==='copying'} onClick={()=>void copy()}>{status==='copying'?'正在复制…':status==='error'?'重试复制引用':'复制已保存引用'}</button>
   {status==='copied'&&<p role="status" className={s.notice}>已复制保存的引用原文。</p>}
   {status==='error'&&<p role="alert" className={s.error}>复制失败：{error}。已保存记录不受影响，可重试。</p>}
  </>:<p className={s.muted}>无外部引用。</p>}
 </div>
}

function AcceptanceEvidence({record,verificationsById}:{record:Acceptance;verificationsById:Map<string,Verification>}){
 let ids:string[]|null=null
 try{const parsed:unknown=JSON.parse(record.verification_ids);if(Array.isArray(parsed)&&parsed.every(id=>typeof id==='string'))ids=[...new Set(parsed)]}catch{/* Keep legacy data readable even if the stored ID list is malformed. */}
 return <article className={s.evidenceCard} data-acceptance-id={record.id}>
  <h4>人工验收{record.passed?'通过':'不通过'}</h4><p className={s.pre}>{record.notes}</p><p className={s.muted}>登记时间：{record.created_at}</p>
  <strong>依据验证</strong>
  {ids===null?<><p role="alert">验收依据格式异常，无法定位关联验证。</p><pre>{record.verification_ids}</pre></>:ids.length===0?<p>未记录关联验证。</p>:<ul>{ids.map(id=>{
   const proof=verificationsById.get(id)
   return <li key={id}>{proof?<><VerificationLink record={proof}/><p className={s.pre}>{proof.notes}</p></>:<span role="alert">依据记录不存在或不属于本执行：{id}</span>}</li>
  })}</ul>}
 </article>
}

export function ExecutionEvidence({execution,verifications,acceptances,renderExtra}:{execution:Execution;verifications:Verification[];acceptances:Acceptance[];renderExtra?:(record:Verification,proofs:Verification[])=>ReactNode}){
 const proofs=verifications.filter(v=>v.execution_id===execution.id),reviews=acceptances.filter(a=>a.execution_id===execution.id)
 const verificationsById=new Map(proofs.map(proof=>[proof.id,proof]))
 return <div className={s.executionEvidence}>
  <h3>验证记录 · {proofs.length}</h3>{proofs.length===0&&<p className={s.muted}>未登记验证；实现成功不等于已验证。</p>}
  {proofs.map(v=>{
   const resolver=proofs.find(p=>p.id===v.resolved_by&&p.passed===1)
   const resolved=v.passed?proofs.filter(p=>!p.passed&&p.resolved_by===v.id):[]
   return <article key={v.id} id={'verification-'+v.id} tabIndex={-1} className={s.evidenceCard} data-verification-id={v.id}>
    <h4>{v.passed?'验证通过':'验证失败'}</h4>
    <dl className={s.detailFacts}>{[['验证方式',methodNames[v.method]??v.method],['验证范围',v.scope],['实际命令',v.command||'未记录命令'],['所针对状态',v.state],['覆盖全部范围',v.covers_scope?'是':'否'],['结果说明',v.notes],['登记时间',v.created_at]].map(([label,value])=><div key={label}><dt>{label}</dt><dd className={s.pre}>{value}</dd></div>)}</dl>
    {!v.passed&&(v.resolved_by?<div>解决此失败：{resolver?<VerificationLink record={resolver}/>:<span role="alert">解决记录不存在或不是本执行的通过验证：{v.resolved_by}</span>}</div>:<p className={s.warning}>此失败尚未解决。</p>)}
    {resolved.length>0&&<div>已解决的失败：<ul>{resolved.map(failed=><li key={failed.id}><VerificationLink record={failed}/></li>)}</ul></div>}
    <SavedReferences execution={execution} record={v}/>
    {renderExtra?.(v,proofs)}
   </article>
  })}
  <h3>人工验收记录 · {reviews.length}</h3>{reviews.length===0&&<p className={s.muted}>未登记人工验收；验证通过不等于已验收。</p>}
  {reviews.map(a=><AcceptanceEvidence key={a.id} record={a} verificationsById={verificationsById}/>)}
 </div>
}
