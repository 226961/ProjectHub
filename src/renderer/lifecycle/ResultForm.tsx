import {useState} from 'react'
import {executionOutcomeLabels,type EvidenceCheckInput,type FlowDetail} from '../../shared/lifecycle'
import type {RetrievedContextItem,RetrievedContextSelection} from '../../shared/memory'
import {ContextRetrieval} from '../memory/ContextRetrieval'
import {EvidenceCheckPanel} from './EvidenceCheckPanel'
import {taskStatusLabels} from '../../shared/projects'
import {FormPanel,TextField,unwrap,type ConflictComparison} from '../projects/FormPanel'
import s from '../projects/workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'
// Keep this in sync with the evidence check input limit enforced by the backend.
const MAX_RETRIEVED_SELECTION=12
export type RecordPurpose='execution'|'verification'|'acceptance'|'combined'
type ResultFormProps={flow:FlowDetail;onClose:()=>void;onSaved:()=>Promise<void>;initialPurpose?:RecordPurpose;onStateChange?:(dirty:boolean,busy:boolean)=>void;onChangeStatus?:()=>void}
export function ResultForm({flow:initialFlow,onClose,onSaved,onStateChange,initialPurpose='execution',onChangeStatus}:ResultFormProps){
 const [reviewedFlow,setReviewedFlow]=useState<FlowDetail|null>(null)
 const flow=reviewedFlow??initialFlow
 const [purpose,setPurpose]=useState<RecordPurpose>(initialPurpose)
 const eligible=flow.executions.filter(e=>e.id===flow.task.current_execution_id&&e.work_epoch===flow.task.work_epoch&&e.outcome==='SUCCESS')
 const key={project_id:flow.task.project_id,task_id:flow.task.id}
 const [executionId,setExecutionId]=useState(initialPurpose==='verification'||initialPurpose==='acceptance'?eligible[0]?.id??'':''),[actor,setActor]=useState(''),[outcome,setOutcome]=useState(''),[summary,setSummary]=useState(''),[state,setState]=useState(''),[snapshotId,setSnapshotId]=useState('')
 const [gitStateBusy,setGitStateBusy]=useState(false),[gitStateHint,setGitStateHint]=useState('')
 const [retrievedSelection,setRetrievedSelection]=useState<RetrievedContextSelection[]>([])
 const [retrievalContext,setRetrievalContext]=useState<RetrievedContextItem[]>([])
 function addRetrievedContext(item:RetrievedContextItem){
  setRetrievalContext(previous=>previous.some(entry=>entry.source_type===item.source_type&&entry.source_id===item.source_id)?previous:[...previous,item])
  selectRetrievedContext(item,true)
 }
 function selectRetrievedContext(item:RetrievedContextItem,selected:boolean){
  const isItem=(entry:RetrievedContextSelection)=>entry.source_type===item.source_type&&entry.source_id===item.source_id
  setRetrievedSelection(previous=>{
   if(!selected)return previous.filter(entry=>!isItem(entry))
   if(previous.length>=MAX_RETRIEVED_SELECTION||previous.some(isItem))return previous
   return [...previous,{source_type:item.source_type,source_id:item.source_id,content_hash:item.content_hash}]
  })
 }
 /** 从项目绑定的 Git 仓库只读获取当前分支/提交与工作区标记，填入“代码或文档状态”减少手抄。 */
 async function fillGitState(){
  if(gitStateBusy)return
  setGitStateBusy(true);setGitStateHint('')
  try{
   const status=unwrap(await window.projectHub.data.git({project_id:key.project_id}))
   if(status.kind==='OK'||status.kind==='DETACHED'){
    const label=[status.branch??'detached',status.commit,status.dirty?'dirty':'clean'].filter(Boolean).join(' ')
    setState(label)
    setGitStateHint(`已填入当前仓库状态：${label}`)
   }else{
    setGitStateHint(status.message||'当前项目未绑定可用 Git 仓库，请手动填写。')
   }
  }catch(error){
   setGitStateHint(error instanceof Error?error.message:String(error))
  }finally{setGitStateBusy(false)}
 }
 const [includeVerification,setHasVerification]=useState(false),[method,setMethod]=useState('MANUAL'),[scope,setScope]=useState(''),[command,setCommand]=useState(''),[verificationResult,setVerificationResult]=useState(''),[covers,setCovers]=useState(false),[notes,setNotes]=useState(''),[references,setReferences]=useState(''),[resolves,setResolves]=useState<string[]>([])
 const [includeAcceptance,setHasAcceptance]=useState(false),[decision,setDecision]=useState(''),[acceptanceNotes,setAcceptanceNotes]=useState('')
 const execution=eligible.find(e=>e.id===executionId)
 const newExecution=purpose==='execution'||(purpose==='combined'&&!executionId)
 const hasVerification=purpose==='verification'||(purpose==='combined'&&includeVerification)
 const hasAcceptance=purpose==='acceptance'||(purpose==='combined'&&includeAcceptance)
 const dirtyValues={purpose,executionId,actor,outcome,summary,state,snapshotId,includeVerification,method,scope,command,verificationResult,covers,notes,references,resolves,includeAcceptance,decision,acceptanceNotes}
 const unsubmitted=Boolean((!newExecution&&(actor||outcome||summary||state||snapshotId))||(!hasVerification&&(scope||command||verificationResult||covers||notes||references||resolves.length||method!=='MANUAL'))||(!hasAcceptance&&(decision||acceptanceNotes)))
 const missingTarget=!newExecution&&!execution
 // 独立验收沿用当前后端资格；组合登记含本次验证时由后端原子判定本次证据。
 const acceptanceUnavailable=hasAcceptance&&(purpose!=='combined'||!hasVerification)&&flow.coverage?.ready!==true
 const requiresReopen=flow.task.status==='ACCEPTED'&&((hasVerification&&verificationResult==='FAIL')||(hasAcceptance&&decision==='FAIL')||(newExecution&&outcome==='SUCCESS'))
 const openFailures=flow.verifications.filter(v=>v.execution_id===executionId&&!v.passed&&!v.resolved_by)
 const staleResolves=hasVerification?resolves.filter(id=>!openFailures.some(v=>v.id===id)):[]
 const staleSnapshot=newExecution&&!!snapshotId&&!flow.snapshots.some(item=>item.id===snapshotId)
 function changePurpose(next:RecordPurpose){
  setPurpose(next);setResolves([])
  if(next==='execution')setExecutionId('')
  else if(next==='verification'||next==='acceptance'){
   // 冲突后的草稿必须由用户选定新目标，切换登记目的不能代选替代执行。
   setExecutionId(previous=>reviewedFlow?previous:eligible[0]?.id??'')
  }
 }

 // 读取同一任务的最新对象，确认前不更新表单参照；不把验证/验收草稿自动迁到新执行。
 async function reviewConflict():Promise<ConflictComparison>{
  const latest=unwrap(await window.projectHub.flow.detail(key))
  const original=flow.task, current=latest.task
  if(current.project_id!==key.project_id||current.id!==key.task_id)throw new Error('读取结果不属于当前项目和任务。')
  const currentExecution=(detail:FlowDetail)=>detail.executions.find(item=>item.id===detail.task.current_execution_id)
  return {title:'登记对象已变化：请核对后再提交',fields:[
   {label:'任务修订',original:original.revision,latest:current.revision},
   {label:'工作轮次',original:original.work_epoch,latest:current.work_epoch},
   {label:'任务状态',original:taskStatusLabels[original.status],latest:taskStatusLabels[current.status]},
   {label:'当前执行标识',original:original.current_execution_id,latest:current.current_execution_id},
   {label:'执行所针对状态',original:currentExecution(flow)?.state,latest:currentExecution(latest)?.state},
   {label:'允许修改范围',original:original.scope,latest:current.scope},
   ...([['任务标题','title'],['任务说明','description'],['禁止修改范围','non_goals'],['验收条件','acceptance']] as const)
    .filter(([,field])=>original[field]!==current[field]).map(([label,field])=>({label,original:original[field],latest:current[field]})),
  ],apply:()=>setReviewedFlow(latest)}
 }
 const payload={...key,expected_revision:flow.task.revision,execution_id:newExecution?null:executionId||null,execution:!newExecution?null:{actor,outcome,state,summary,snapshot_id:snapshotId||null},verification:hasVerification?{method,scope,command,state:execution?.state??state,passed:verificationResult==='PASS',covers_scope:covers,notes,references,resolves}:null,acceptance:hasAcceptance?{passed:decision==='PASS',notes:acceptanceNotes,verification_ids:[]}:null}
 // 核对只发送证据字段，空结论不能被当成已验证失败；人工验收草稿不进入模型。
 const checkExecution:EvidenceCheckInput['execution']=actor.trim()&&summary.trim()&&state.trim()&&(outcome==='SUCCESS'||outcome==='FAILED'||outcome==='INTERRUPTED')?{actor,outcome,summary,state}:null
 const evidenceInput:EvidenceCheckInput|null=hasVerification&&scope.trim()&&notes.trim()&&
  (verificationResult==='PASS'||verificationResult==='FAIL')&&(method==='MANUAL'||method==='TEST'||method==='BUILD')&&
  (newExecution?checkExecution:execution)?{
  ...key,expected_revision:flow.task.revision,execution_id:newExecution?null:executionId,
  execution:newExecution?checkExecution:null,
  verification:{method,scope,command,passed:verificationResult==='PASS',covers_scope:covers,notes,references},
 }:null
 // 只恢复输入和原目标，人工验收决定、覆盖声明及模型上下文选择必须重新确认。
 const draft=useFormDraft({scope:[key.project_id,'result',key.task_id],values:dirtyValues,reference:flow.task,restore:input=>{
  setPurpose(input.purpose);setExecutionId(input.executionId);setActor(input.actor);setOutcome(input.outcome);setSummary(input.summary);setState(input.state);setSnapshotId(input.snapshotId)
  setHasVerification(input.includeVerification);setMethod(input.method);setScope(input.scope);setCommand(input.command);setVerificationResult(input.verificationResult);setCovers(false);setNotes(input.notes);setReferences(input.references);setResolves(input.resolves)
  setHasAcceptance(false);setDecision('');setAcceptanceNotes(input.acceptanceNotes);setRetrievedSelection([]);setRetrievalContext([])
 }})
 return   <FormPanel draft={draft} heading="h2" title="登记结果" guardCancel={false} onStateChange={onStateChange} disabled={acceptanceUnavailable||missingTarget||unsubmitted||staleResolves.length>0||staleSnapshot||requiresReopen} dirtyValues={dirtyValues} onCancel={onClose} onSaved={onSaved} payload={payload} save={request_id=>window.projectHub.flow.record({...payload,request_id} as Parameters<typeof window.projectHub.flow.record>[0])} readReceipt={request_id=>window.projectHub.flow.recordReceipt({...key,request_id})} onConflict={reviewConflict} label="保存结果记录">
   <label>登记目的<select aria-label="登记目的" value={purpose} onChange={e=>changePurpose(e.target.value as RecordPurpose)}><option value="execution">登记执行结果</option><option value="verification">补充实际验证</option><option value="acceptance">作出人工验收</option><option value="combined">组合登记（一次提交）</option></select></label>
   <p className={s.muted}>只登记本次实际完成的事项。执行成功不等于验证通过或人工验收。</p>
   {acceptanceUnavailable&&<p role="alert" className={s.warning}>当前后端验收前置条件未满足，请先补充有效验证。快捷入口不自动确认验收。</p>}
   {requiresReopen&&<div role="alert" className={s.warning}><span>此次登记会改变已验收状态。请保留必要草稿，先通过「调整任务状态」明确重开并填写原因，再登记新一轮结果。</span>{onChangeStatus&&<button type="button" className={s.secondary} onClick={onChangeStatus}>去调整任务状态</button>}</div>}
   {unsubmitted&&<p role="alert" className={s.warning}>其他登记目的中仍有未保存输入。本次提交不会包含它们：请返回对应目的清空输入，或选择组合登记并勾选相关事项一起保存。</p>}
   {reviewedFlow&&<p role="status" className={s.notice}>草稿已保留。当前参考：修订 {flow.task.revision} · 第 {flow.task.work_epoch} 轮 · {taskStatusLabels[flow.task.status]}。复核内容后再保存。</p>}
   {missingTarget&&<p role="status" className={s.warning}>{executionId?'原执行不再是当前有效执行，草稿未转移。请重新选择并核对验证或验收内容。':eligible.length?'请选择本次登记实际针对的执行。':'暂无当前轮次的有效成功执行，请先登记成功执行结果；旧轮次记录仍可在历史中查看。'}</p>}
   {staleSnapshot&&<p role="status" className={s.warning}>原交接快照已不可用，请重新选择或改为不关联交接快照。</p>}
   {staleResolves.length>0&&<div className={s.warning}><p>部分选择的失败记录已解决或不再属于本次执行，请核对后解除过期选择。</p><button type="button" onClick={()=>setResolves(resolves.filter(id=>!staleResolves.includes(id)))}>解除过期的失败记录选择</button></div>}
   {purpose!=='execution'&&<label>执行记录<select aria-label="执行记录" value={executionId} onChange={e=>{setExecutionId(e.target.value);setResolves([])}}><option value="">{purpose==='combined'?'登记一次新执行':'请选择有效成功执行'}</option>{missingTarget&&executionId&&<option value={executionId} disabled>原执行已不可用 · {executionId.slice(0,8)}</option>}{eligible.map(e=><option key={e.id} value={e.id}>{e.actor} · {executionOutcomeLabels[e.outcome]} · {e.summary.slice(0,30)} · 第{e.work_epoch}轮</option>)}</select></label>}
   {newExecution?<><TextField label="执行者或工具（必填）" value={actor} onChange={setActor} required maxLength={200}/><label>执行结果（必选）<select aria-label="执行结果（必选）" required value={outcome} onChange={e=>setOutcome(e.target.value)}><option value="">请选择实际结果</option><option value="SUCCESS">成功</option><option value="FAILED">失败</option><option value="INTERRUPTED">中断</option></select></label><TextField label="结果摘要（必填）" value={summary} onChange={setSummary} required multiline maxLength={20000}/><TextField label="代码或文档状态（必填）" value={state} onChange={setState} required maxLength={5000}/><div className={s.actions}><button type="button" className={s.secondary} disabled={gitStateBusy} onClick={()=>void fillGitState()}>{gitStateBusy?'正在读取仓库状态…':'读取当前 Git 提交'}</button>{gitStateHint&&<span className={s.muted}>{gitStateHint}</span>}</div><label>使用的交接快照<select aria-label="使用的交接快照" value={snapshotId} onChange={e=>setSnapshotId(e.target.value)}><option value="">未记录交接内容</option>{staleSnapshot&&<option value={snapshotId} disabled>原快照已不可用</option>}{flow.snapshots.map(s=><option key={s.id} value={s.id}>{s.id.slice(0,8)} · {s.created_at}</option>)}</select></label></>:<p className={s.muted}>所针对状态：{execution?.state}。只允许当前轮次、当前成功执行推进状态。</p>}
   {purpose==='combined'&&<label className={s.check}><input type="checkbox" checked={hasVerification} onChange={e=>setHasVerification(e.target.checked)}/>本次登记实际验证</label>}
   {hasVerification&&<><label>验证方式<select aria-label="验证方式" value={method} onChange={e=>setMethod(e.target.value)}><option value="MANUAL">人工检查</option><option value="TEST">测试</option><option value="BUILD">构建</option></select></label><TextField label="验证范围（必填）" value={scope} onChange={setScope} required multiline maxLength={5000}/><TextField label="实际命令（可选）" value={command} onChange={setCommand} maxLength={5000}/><label>验证结论（必选）<select aria-label="验证结论（必选）" value={verificationResult} onChange={e=>setVerificationResult(e.target.value)} required><option value="">请选择实际结论</option><option value="PASS">通过</option><option value="FAIL">失败</option></select></label><label className={s.check}><input type="checkbox" checked={covers} onChange={e=>setCovers(e.target.checked)}/>此验证覆盖本次任务的全部验收范围</label><TextField label="实际观察与验证说明（必填）" value={notes} onChange={setNotes} required multiline maxLength={10000}/><TextField label="证据引用（可选，不复制外部文件）" value={references} onChange={setReferences} multiline maxLength={10000}/>{openFailures.map(v=><label className={s.check} key={v.id}><input type="checkbox" checked={resolves.includes(v.id)} onChange={e=>setResolves(e.target.checked?[...resolves,v.id]:resolves.filter(id=>id!==v.id))}/>本次复核解决失败：{v.scope}</label>)}</>}
   {hasVerification&&<>
    <ContextRetrieval projectId={key.project_id} taskId={key.task_id} onInsert={addRetrievedContext}/>
    {retrievalContext.length>0&&<fieldset><legend>选择随 AI 核对发送的历史片段（{retrievedSelection.length}/{MAX_RETRIEVED_SELECTION}）</legend>
     {retrievalContext.map(item=>{
      const selected=retrievedSelection.some(entry=>entry.source_type===item.source_type&&entry.source_id===item.source_id)
      return <label className={s.check} key={`${item.source_type}:${item.source_id}`}>
       <input type="checkbox" checked={selected} disabled={!selected&&retrievedSelection.length>=MAX_RETRIEVED_SELECTION} onChange={event=>selectRetrievedContext(item,event.target.checked)}/>
       {item.title}<span className={s.pre}>{item.content}</span>
      </label>
     })}
    </fieldset>}
    <EvidenceCheckPanel input={evidenceInput} retrievedContext={retrievedSelection}/>
   </>}
   {purpose==='combined'&&<label className={s.check}><input type="checkbox" checked={hasAcceptance} onChange={e=>setHasAcceptance(e.target.checked)}/>本人现在作出人工验收决定</label>}
   {hasAcceptance&&<><p className={s.warning}>验收会关联本执行的有效验证。通过后清除已完成任务的关注关系；不通过则回到新一轮进行中，旧记录保留。</p><label>人工验收决定（必选）<select aria-label="人工验收决定（必选）" required value={decision} onChange={e=>setDecision(e.target.value)}><option value="">请选择本人的决定</option><option value="PASS">通过</option><option value="FAIL">不通过</option></select></label><TextField label="验收依据或不通过原因（必填）" value={acceptanceNotes} onChange={setAcceptanceNotes} required multiline maxLength={10000}/></>}
  </FormPanel>
}
