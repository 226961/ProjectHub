import {useState} from 'react'
import type {ContextRetrievalResult,RetrievedContextItem} from '../../shared/memory'
import s from '../projects/workspace.module.css'

/** Independent history retrieval draft; consent applies only to remote embeddings. */
export function ContextRetrieval({projectId,taskId,onInsert}:{projectId:string;taskId?:string;onInsert?:(item:RetrievedContextItem)=>void}){
 const [query,setQuery]=useState(''),[allowRemote,setAllowRemote]=useState(false),[busy,setBusy]=useState(false)
 const [result,setResult]=useState<ContextRetrievalResult|null>(null),[error,setError]=useState(''),[selected,setSelected]=useState<string[]>([])
 async function search(){
  if(busy||!query.trim())return
  setBusy(true);setError('');setResult(null)
  try{
   const response=await window.projectHub.context.retrieve({project_id:projectId,task_id:taskId,query:query.trim(),allow_remote_embedding:allowRemote,token_budget:1200,top_k:6,source_types:['memory','issue','decision','task','snapshot']})
   if(!response.ok)throw new Error(response.error.message)
   setResult(response.value)
  }catch(problem){setError(problem instanceof Error?problem.message:'检索失败，请稍后重试。')}
  finally{setBusy(false)}
 }
 return <section className={s.section} aria-label="检索关联历史"><h3>检索关联历史</h3>
  <p className={s.muted}>只返回相关的项目记忆、问题、决策、任务与交接片段；不会覆盖原草稿。选择结果后由你决定是否复制到上下文。</p>
  <label>检索问题<textarea value={query} maxLength={500} rows={3} onChange={event=>setQuery(event.target.value)}/></label>
  <label className={s.check}><input type="checkbox" checked={allowRemote} disabled={busy} onChange={event=>setAllowRemote(event.target.checked)}/>允许在本地向量不可用时将查询和候选文本发送到远程 Embeddings 服务。不勾选时不外发，仍可使用已配置的本地向量；没有可用向量时使用本地 BM25。</label>
  <div className={s.actions}><button type="button" className={s.secondary} disabled={busy||!query.trim()} onClick={()=>void search()}>{busy?'正在检索…':'检索关联历史'}</button></div>
  {error&&<p role="alert" className={s.warning}>{error}</p>}
  {result&&<div><p>{result.usage.mode==='HYBRID'?'混合检索':'本地 BM25'} · {result.items.length} 条 · 约 {result.used_tokens}/{result.token_budget} Token{result.usage.fallback_reason?` · ${result.usage.fallback_reason}`:''}</p>
   {!result.items.length&&<p>没有找到相关历史。原有上下文草稿未修改。</p>}
   {result.items.map((item,index)=>{const id=`${item.source_type}:${item.source_id}`;return <details key={`${id}:${index}`}><summary>{item.title} · {item.source_type} · {item.score}</summary><pre className={s.pre}>{item.content}</pre>{onInsert&&<button type="button" className={s.secondary} onClick={()=>{onInsert(item);setSelected(previous=>previous.includes(id)?previous:[...previous,id])}}>{selected.includes(id)?'已加入草稿':'加入草稿'}</button>}</details>})}
  </div>}
 </section>
}
