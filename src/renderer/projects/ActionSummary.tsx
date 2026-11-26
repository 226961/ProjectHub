import {useState} from 'react'
import type {ProjectActionSummary,ProjectRecordTarget} from '../../shared/projects'
import s from './workspace.module.css'

// 较长的下一步就地展开；时间来自整条项目记忆，不制造 next_step 的独立更新时间。
export function NextStepSummary({memory,onOpen,onEdit}:{memory:ProjectActionSummary['memory'];onOpen?:()=>void;onEdit?:()=>void}){
 const [expanded,setExpanded]=useState(false)
 const text=memory?.next_step||''
 return <div className={s.nextStepSummary} aria-label="下一步行动">
  <div className={s.rowHeading}><strong>下一步行动</strong>{onEdit&&<button className={s.link} onClick={onEdit}>编辑下一步</button>}</div>
  <p className={expanded?s.pre:s.clampText}>{text||'尚未记录下一步行动'}</p>
  {text&&(text.length>160||text.includes('\n'))&&<button className={s.link} aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?'收起下一步':'展开完整下一步'}</button>}
  {memory&&<p className={s.muted}>项目记忆更新于 <time dateTime={memory.updated_at}>{new Date(memory.updated_at).toLocaleString('zh-CN')}</time></p>}
  <p className={s.muted}>关注任务和文字下一步独立，请核对是否一致。</p>
  {onOpen&&<button className={s.link} onClick={onOpen}>查看原项目记忆</button>}
 </div>
}

export function BlockReason({reason,truncated=false}:{reason:string;truncated?:boolean}){
 return <p className={s.clampText}><strong>阻塞原因：</strong>{reason||'未记录阻塞原因'}{truncated&&'…'}</p>
}

// 只呈现原记录的摘要及定位，不复制为新的任务或问题，超过摘要容量明确提供全部入口。
export function ActionIssues({summary,blockedCount,onTarget,onAllBlocked,onAllIssues}:{summary:ProjectActionSummary;blockedCount:number;onTarget:(target:ProjectRecordTarget)=>void;onAllBlocked:()=>void;onAllIssues:()=>void}){
 return <section className={s.section} aria-label="阻塞与问题摘要">
  <h2>阻塞与未解决问题</h2>
  {summary.blocked_tasks.map(task=><article key={task.id} className={s.actionIssue}>
   <button className={s.link} onClick={()=>onTarget({kind:'task',id:task.id})}>{task.title}</button>
   <BlockReason reason={task.reason} truncated={task.truncated}/>
   <button className={s.link} onClick={()=>onTarget({kind:'task',id:task.id})}>查看原任务</button>
  </article>)}
  {blockedCount>0&&<button className={s.link} onClick={onAllBlocked}>查看全部阻塞任务（{blockedCount}）</button>}
  {summary.open_issues.map(issue=><article key={issue.id} className={s.actionIssue}>
   <button className={s.link} onClick={()=>onTarget({kind:'issue',id:issue.id})}>{issue.title}</button>
   <p className={s.clampText}>{issue.details||'未记录问题详情'}{issue.truncated&&'…'}</p>
   <button className={s.link} onClick={()=>onTarget({kind:'issue',id:issue.id})}>查看原问题</button>
  </article>)}
  <p><button className={s.link} onClick={onAllIssues}>查看全部问题（{summary.open_issue_count} 项未解决）</button></p>
  {blockedCount===0&&summary.open_issue_count===0&&<p className={s.muted}>没有当前阻塞或未解决问题。</p>}
 </section>
}
