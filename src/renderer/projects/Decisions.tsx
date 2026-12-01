import {useEffect,useState} from 'react'
import type {Decision,DecisionDetail} from '../../shared/decisions'
import type {ProjectDetail,Task} from '../../shared/projects'
import {FormPanel,TextField,unwrap} from './FormPanel'
import s from './workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

type Tasks=Pick<Task,'id'|'title'>[]
type ListProps={decisions:Decision[];tasks:Tasks;onEdit:(decision?:Decision)=>void;onHistory:(id:string)=>void}
const taskName=(id:string|null,tasks:Tasks)=>id?(tasks.find(t=>t.id===id)?.title??id):'不关联任务'
const date=(value:string)=>new Date(value).toLocaleString('zh-CN')
export function DecisionList({decisions,tasks,onEdit,onHistory}:ListProps){
 return <section className={s.section} aria-label="技术决策"><div className={s.titleRow}><div><h2>技术决策</h2><p className={s.muted}>记录为什么这样做；修订保留历史，不改变任务状态或当前主线。</p></div><button onClick={()=>onEdit()}>新增技术决策</button></div>
 {!decisions.length&&<p className={s.muted}>暂无技术决策，可以先记录一项实际选择及理由。</p>}
 {decisions.map(d=><article className={s.task} key={d.id} aria-label={'决策：'+d.title}><div className={s.titleRow}><h3>{d.title}</h3><span className={s.tag}>第 {d.revision} 版</span></div><p className={s.pre}>{d.conclusion}</p><p className={s.muted}>{taskName(d.task_id,tasks)} · 更新于 {date(d.updated_at)}</p><div className={s.actions}><button className={s.secondary} onClick={()=>onEdit(d)}>修订决策</button><button className={s.link} onClick={()=>onHistory(d.id)}>查看修订历史</button></div></article>)}
 </section>
}
export function DecisionHistory({detail,tasks}:{detail:DecisionDetail;tasks:Tasks}){
 return <section className={s.section} aria-label="决策修订历史"><h2>{detail.decision.title} · 修订历史</h2><p className={s.muted}>包含创建时的首版及全部修订，不受最近 100 条操作历史限制。以下内容按修订时保存。</p>
 {detail.revisions.map(r=><article className={s.task} key={r.revision}><h3>第 {r.revision} 版 · {date(r.created_at)}</h3><dl className={s.detailFacts}><div><dt>标题</dt><dd>{r.title}</dd></div><div><dt>关联任务</dt><dd>{taskName(r.task_id,tasks)}</dd></div></dl><h4>结论</h4><p className={s.pre}>{r.conclusion}</p><h4>理由</h4><p className={s.pre}>{r.rationale}</p><h4>备选方案</h4><p className={s.pre}>{r.alternatives||'未记录'}</p><h4>影响</h4><p className={s.pre}>{r.impact||'未记录'}</p></article>)}
 </section>
}
export function DecisionsPanel({projectId,tasks,onEdit}:{projectId:string;tasks:Tasks;onEdit:ListProps['onEdit']}){
 const [decisions,setDecisions]=useState<Decision[]>([]),[selected,setSelected]=useState<string|null>(null),[detail,setDetail]=useState<DecisionDetail|null>(null),[error,setError]=useState(''),[historyError,setHistoryError]=useState(''),[loading,setLoading]=useState(true),[retry,setRetry]=useState(0),[historyRetry,setHistoryRetry]=useState(0)
 useEffect(()=>{let active=true;setLoading(true);setError('');setDecisions([]);setSelected(null);setDetail(null)
  void window.projectHub.decisions.list({project_id:projectId}).then(result=>{const list=unwrap(result);if(active)setDecisions(list)}).catch(e=>{if(active)setError(e instanceof Error?e.message:'决策读取失败，请重试。')}).finally(()=>{if(active)setLoading(false)})
  return ()=>{active=false}
 },[projectId,retry])
 useEffect(()=>{let active=true;setDetail(null);setHistoryError('');if(!selected)return
  void window.projectHub.decisions.detail({project_id:projectId,decision_id:selected}).then(result=>{const data=unwrap(result);if(active)setDetail(data)}).catch(e=>{if(active)setHistoryError(e instanceof Error?e.message:'修订历史读取失败，请重试。')})
  return ()=>{active=false}
 },[selected,projectId,historyRetry])
 if(loading)return <p role="status">正在读取技术决策…</p>
 return <>{error&&<div role="alert" className={s.error}><p>{error}</p><button onClick={()=>setRetry(n=>n+1)}>重试读取决策</button></div>}
 {!error&&<DecisionList decisions={decisions} tasks={tasks} onEdit={onEdit} onHistory={id=>setSelected(id)}/>}
 {selected&&(historyError?<div role="alert" className={s.error}><p>{historyError}</p><button onClick={()=>setHistoryRetry(n=>n+1)}>重试修订历史</button></div>:detail?<DecisionHistory detail={detail} tasks={tasks}/>:<p role="status">正在读取修订历史…</p>)}
 </>
}
export function DecisionForm({detail,item,onCancel,onSaved}:{detail:ProjectDetail;item?:Decision;onCancel:()=>void;onSaved:(id:string)=>Promise<void>}){
 const [data,setData]=useState({title:item?.title??'',conclusion:item?.conclusion??'',rationale:item?.rationale??'',task_id:item?.task_id??null,alternatives:item?.alternatives??'',impact:item?.impact??''})
 const payload={project_id:detail.project.id,id:item?.id??null,expected_revision:item?.revision??null,data}
 const draft=useFormDraft({scope:[detail.project.id,'decision',item?.id??'new'],values:data,reference:item??null,restore:setData})
 return <FormPanel draft={draft} title={item?'修订技术决策':'新增技术决策'} onCancel={onCancel} onSaved={onSaved} payload={payload} save={request_id=>window.projectHub.decisions.save({...payload,request_id})} label={item?'保存修订':'保存决策'}>
 <p className={s.muted}>所属项目：{detail.project.name}。修订会保留之前的结论、理由和关联；不自动改变任务或主线。</p>
 <TextField label="决策标题（必填）" value={data.title} onChange={title=>setData({...data,title})} required maxLength={150}/>
 <TextField label="决策结论（必填）" value={data.conclusion} onChange={conclusion=>setData({...data,conclusion})} required multiline maxLength={10000}/>
 <TextField label="决策理由（必填）" value={data.rationale} onChange={rationale=>setData({...data,rationale})} required multiline maxLength={10000}/>
 <label>关联任务（可选）<select aria-label="关联任务（可选）" value={data.task_id??''} onChange={e=>setData({...data,task_id:e.target.value||null})}><option value="">不关联任务</option>{detail.tasks.map(t=><option value={t.id} key={t.id}>{t.title}</option>)}</select></label>
 <TextField label="备选方案（可选）" value={data.alternatives} onChange={alternatives=>setData({...data,alternatives})} multiline maxLength={10000}/>
 <TextField label="影响（可选）" value={data.impact} onChange={impact=>setData({...data,impact})} multiline maxLength={10000}/>
 </FormPanel>
}
