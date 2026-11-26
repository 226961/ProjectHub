import {useState,type ReactNode} from 'react'
import {executionOutcomeLabels,type Execution} from '../../shared/lifecycle'
import {taskStatusLabels,type Task} from '../../shared/projects'
import s from './ExecutionHistoryLayout.module.css'

export interface ExecutionHistoryLayoutProps {
 task:Task
 executions:Execution[]
 targetExecutionId?:string
 renderExecution:(execution:Execution)=>ReactNode
}


// 轮次只用于分组；所有选择和证据归属始终使用执行 ID。
function ordered(executions:Execution[]){
 return [...executions].sort((a,b)=>b.work_epoch-a.work_epoch||b.created_at.localeCompare(a.created_at)||a.id.localeCompare(b.id))
}
function executionLabel(execution:Execution,task:Task){
 const relation=execution.work_epoch===task.work_epoch?(execution.id===task.current_execution_id?'当前执行':'同轮其他执行'):'旧轮执行'
 return `第 ${execution.work_epoch} 轮 · ${relation} · ${executionOutcomeLabels[execution.outcome]} · ${execution.actor} · ${execution.created_at} · ${execution.id}`
}

/** 展示指定任务的执行历史；证据正文由调用方按执行 ID 提供。 */
export function ExecutionHistoryLayout({task,executions,targetExecutionId,renderExecution}:ExecutionHistoryLayoutProps){
 const own=ordered(executions.filter(execution=>execution.project_id===task.project_id&&execution.task_id===task.id))
 if(targetExecutionId&&!own.some(execution=>execution.id===targetExecutionId))return <section className={s.layout} aria-label="执行历史"><div className={s.warning} role="alert"><h2>目标执行不存在或不属于该任务</h2><p>指定执行：{targetExecutionId}。不会改为显示最新执行。</p></div></section>
 if(!own.length)return <section className={s.layout} aria-label="执行历史"><h2>执行历史</h2><p>尚无执行记录。</p></section>
 // 项目、任务或外部目标改变时重新确定落点；普通数据刷新不会抢走用户的选择。
 return <HistorySelection key={JSON.stringify([task.project_id,task.id,targetExecutionId??null])} task={task} executions={own} targetExecutionId={targetExecutionId} renderExecution={renderExecution}/>
}

function HistorySelection({task,executions,targetExecutionId,renderExecution}:ExecutionHistoryLayoutProps){
 const [selectedId,setSelectedId]=useState(()=>targetExecutionId??executions.find(e=>e.id===task.current_execution_id&&e.work_epoch===task.work_epoch)?.id??executions[0]!.id)
 const [comparing,setComparing]=useState(false)
 const [comparisonId,setComparisonId]=useState('')
 const selected=executions.find(execution=>execution.id===selectedId)
 const previousEpoch=selected?executions.find(execution=>execution.work_epoch<selected.work_epoch)?.work_epoch:undefined
 const previous=executions.filter(execution=>execution.work_epoch===previousEpoch)
 const comparison=previous.find(execution=>execution.id===comparisonId)??previous[0]
 const currentMissing=task.current_execution_id&&!executions.some(execution=>execution.id===task.current_execution_id&&execution.work_epoch===task.work_epoch)

 return <section className={s.layout} aria-label="执行历史">
  <header><h2>执行历史</h2><p className={s.muted}>当前任务状态：{taskStatusLabels[task.status]} · 工作轮次 {task.work_epoch} · 记录按执行分别保留，查看历史不会改变任务状态。</p></header>
  {currentMissing&&<p className={s.warning} role="alert">当前执行 {task.current_execution_id} 不存在、不属于该任务或不在当前轮次。</p>}
  <div className={s.controls}>
   <label>选择执行
    <select value={selected?.id??''} onChange={event=>setSelectedId(event.target.value)}>
     {!selected&&<option value="">所选执行已不存在，请重新选择</option>}
     {[...new Set(executions.map(execution=>execution.work_epoch))].map(epoch=><optgroup key={epoch} label={`第 ${epoch} 轮`}>
      {executions.filter(execution=>execution.work_epoch===epoch).map(execution=><option key={execution.id} value={execution.id}>{executionLabel(execution,task)}</option>)}
     </optgroup>)}
    </select>
   </label>
   <button type="button" aria-pressed={comparing} onClick={()=>setComparing(value=>!value)}>对照上一轮</button>
  </div>
  {!selected?<p className={s.warning} role="alert">所选执行已不存在或不属于该任务；请重新选择，不会自动切换到其他执行。</p>:<>
   <p className={s.band}>{executionLabel(selected,task)}<br/>执行结果：{executionOutcomeLabels[selected.outcome]}<br/>当前轮次：{selected.work_epoch===task.work_epoch?'当前轮次':'旧轮次'}</p>
   {executions.length>1&&<section className={s.recordIndex} aria-label="其他执行摘要"><h3>其他执行摘要</h3>{executions.filter(execution=>execution.id!==selected.id).map(execution=><div key={execution.id}><RecordSummary execution={execution}/><p>{execution.work_epoch===task.work_epoch?'当前轮次':'旧轮次'}{execution.id===task.current_execution_id?' · 当前目标执行':''}</p></div>)}</section>}
   {comparing&&(comparison?<section aria-label="轮次对照" className={s.comparison}>
    <div className={s.comparisonControls}><label>上一轮对照执行
     <select value={comparison.id} onChange={event=>setComparisonId(event.target.value)}>{previous.map(execution=><option key={execution.id} value={execution.id}>{executionLabel(execution,task)}</option>)}</select>
    </label></div>
    <div className={s.grid}><div><h3>上一轮对照执行</h3><RecordSummary execution={comparison}/></div><div><h3>所选执行</h3><RecordSummary execution={selected}/></div></div>
   </section>:<p className={s.band}>没有更早轮次的执行记录。</p>)}
   <details key={selected.id} id={'execution-'+selected.id} data-execution-id={selected.id} tabIndex={-1} className={s.record} open><summary>所选执行 · {selected.id}</summary>
    <h3>所选执行 · {selected.id}</h3>
    <RecordSummary execution={selected}/>
    <details className={s.sources} open><summary>证据来源与记录详情</summary>{renderExecution(selected)}</details>
   </details>
  </>}
 </section>
}

function RecordSummary({execution}:{execution:Execution}){
 return <div className={s.summary}><p><strong>第 {execution.work_epoch} 轮 · {executionOutcomeLabels[execution.outcome]}</strong> · {execution.id}</p><p className={s.pre}>{execution.summary}</p><p className={s.muted}>执行人：{execution.actor} · 登记时间：{execution.created_at}</p></div>
}
