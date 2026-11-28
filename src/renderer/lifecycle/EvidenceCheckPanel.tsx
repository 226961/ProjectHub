import {useState} from 'react'
import type {EvidenceCheckInput,EvidenceCheckResult} from '../../shared/lifecycle'
import type {RetrievedContextSelection} from '../../shared/memory'
import s from '../projects/workspace.module.css'

const verdicts:Record<EvidenceCheckResult['verdict'],string>={PASS:'未发现明显缺口',GAP:'发现验证缺口',INSUFFICIENT_EVIDENCE:'证据不足'}
const severities={HIGH:'高',MEDIUM:'中',LOW:'低'}

/** 只对当前草稿发起核对；草稿变化后隐藏旧建议，执行命令和保存仍由用户决定。 */
export function EvidenceCheckPanel({input,retrievedContext}:{input:EvidenceCheckInput|null;retrievedContext:RetrievedContextSelection[]}){
 const request=input?{...input,retrieved_context:retrievedContext}:null
 const snapshot=request?JSON.stringify(request):null
 const [consent,setConsent]=useState<string|null>(null)
 const [busy,setBusy]=useState(false)
 const [report,setReport]=useState<{snapshot:string;result?:EvidenceCheckResult;error?:string}|null>(null)
 const current=report?.snapshot===snapshot?report:null
 const result=current?.result
 async function check(){
  if(!request||!snapshot||consent!==snapshot||busy)return
  setBusy(true);setConsent(null);setReport(null)
  try{
   const reply=await window.projectHub.flow.checkEvidence(request)
   setReport(reply.ok?{snapshot,result:reply.value}:{snapshot,error:reply.error.message})
  }catch{
   setReport({snapshot,error:'AI 核对无法连接本地服务，仍可正常保存。'})
  }finally{setBusy(false)}
 }
 return <section aria-label="AI 证据核对">
  <p className={s.muted}>AI 核对仅提供建议，不影响保存或人工验收。请先填好实际执行和验证证据。</p>
  <label className={s.check}><input type="checkbox" checked={snapshot!==null&&consent===snapshot} disabled={!snapshot||busy}
   onChange={e=>setConsent(e.target.checked?snapshot:null)}/>同意将任务内容、执行摘要、验证草稿和 Git 文件统计发给已配置的模型服务（不会读取证据附件）</label>
  <div className={s.actions}><button type="button" className={s.secondary} disabled={!snapshot||consent!==snapshot||busy} onClick={()=>void check()}>{busy?'正在核对…':'AI 核对'}</button></div>
  {busy&&<p role="status" className={s.muted}>可以继续编辑或保存；结果仅对应发起时的草稿。</p>}
  {current?.error&&<p role="alert" className={s.warning}>{current.error}</p>}
  {result&&<div className={s.notice} aria-live="polite">
   <strong>{verdicts[result.verdict]}</strong><p>{result.summary}</p>
   {result.covered_items.length>0&&<><strong>已有覆盖</strong><ul>{result.covered_items.map((text,i)=><li key={i}>{text}</li>)}</ul></>}
   {result.missing_edges.length>0&&<><strong>缺失边界</strong><ul>{result.missing_edges.map((edge,i)=><li key={i}>{severities[edge.severity]}风险 · {edge.item}：{edge.reason}</li>)}</ul></>}
   {result.risk_warnings.length>0&&<><strong>风险提示</strong><ul>{result.risk_warnings.map((text,i)=><li key={i}>{text}</li>)}</ul></>}
   {result.suggested_commands.length>0&&<><strong>补测建议（请先核对，不会执行）</strong><ul>{result.suggested_commands.map((text,i)=><li key={i}><code>{text}</code></li>)}</ul></>}
   <small>{result.usage.model} · {result.usage.input_tokens} 输入 / {result.usage.output_tokens} 输出 Token · {result.usage.latency_ms} ms</small>
  </div>}
 </section>
}
