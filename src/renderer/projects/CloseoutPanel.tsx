import {useEffect,useState} from 'react'
import type {CloseoutDecision,CloseoutDraft,CloseoutPreview,CloseoutRecord} from '../../shared/closeout'
import {taskStatusLabels,type ProjectDetail} from '../../shared/projects'
import {FormPanel,TextField,unwrap} from './FormPanel'
import {RecordExports} from './TransferPanel'
import {usePageNavigationBlock} from '../ui/Shell'
import s from './workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

const notes={scope_notes:'交付范围及延期原因',delivery_version:'实际版本',delivery_commit:'实际提交',delivery_form:'交付形态或渠道',references:'交付物引用',unverified:'未验收或未验证事项',follow_up:'遗留及后续安排'} as const
const initial={scope_notes:'',delivery_version:'',delivery_commit:'',delivery_form:'',references:'',unverified:'',follow_up:''}
const outcomeLabel={COMPLETE:'本次范围已结项',INCOMPLETE:'未完成'}

export function CloseoutPanel({detail,onStatus,onUpdated}:{detail:ProjectDetail;onStatus:()=>void;onUpdated?:()=>Promise<void>}){
  const id=detail.project.id
  const [phase,setPhase]=useState(''),[draft,setDraft]=useState<CloseoutDraft|null>(null)
  const [records,setRecords]=useState<CloseoutRecord[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [saved,setSaved]=useState<string|null>(null),[readVersion,refresh]=useState(0),[listError,setListError]=useState('')
  useEffect(()=>{
    let active=true
    setListError('')
    void window.projectHub.closeout.list({project_id:id}).then(result=>{
      if(!active)return
      if(result.ok){setListError('');setRecords(result.value)}else{setRecords([]);setListError(result.error.message)}
    }).catch(error=>{if(active){setRecords([]);setListError(error instanceof Error?error.message:String(error))}})
    return()=>{active=false}
  },[id,readVersion])
  async function generate(){
    setBusy(true);setError('');setSaved(null)
    try{setDraft(unwrap(await window.projectHub.closeout.draft({project_id:id,phase_id:phase||null})))}
    catch(e){setError(String(e))}finally{setBusy(false)}
  }
  function committed(record:string){
    setDraft(null);setSaved(record);refresh(n=>n+1);void onUpdated?.().catch(()=>{})
  }
  return <section className={s.section} aria-label="阶段与项目结项">
    <h2>阶段与项目结项</h2>
    {!draft&&<div className={s.actions}><label className={s.inlineLabel}>结项范围<select value={phase} disabled={busy} onChange={e=>setPhase(e.target.value)}>
      <option value="">整个项目</option>{detail.phases.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}
    </select></label><button className={s.secondary} disabled={busy} onClick={()=>void generate()}>生成收尾草稿</button></div>}
    {error&&<p role="alert" className={s.error}>{error}</p>}
    {draft&&<DraftForm project={id} draft={draft} setDraft={setDraft} onCancel={()=>setDraft(null)} committed={committed}/>}
    {saved&&<div className={s.actions}><p role="status">摘要已保存。项目状态未改变。</p><button className={s.secondary} onClick={onStatus}>另行调整项目状态</button></div>}
    <details className={s.executionRecord} open={saved?true:undefined}><summary>已保存的摘要 · {records.length}</summary>
      {listError&&<p role="alert">{listError} <button className={s.link} onClick={()=>refresh(n=>n+1)}>重读摘要</button></p>}
      {records.map(item=><details className={s.executionRecord} key={item.id} open={saved===item.id||undefined}>
        <summary>{item.phase_id?(detail.phases.find(phase=>phase.id===item.phase_id)?.name??'阶段'):'项目'} · {outcomeLabel[item.outcome]} · {new Date(item.created_at).toLocaleString('zh-CN')} · {item.id.slice(0,8)}</summary>
        <pre className={s.pre}>{item.body}</pre><RecordExports project={id} record={item.id} purpose="CLOSEOUT"/>
      </details>)}
    </details>
  </section>
}

// 编辑后必须重新预览、确认；来源冲突只读取新草稿，应用后继续保留用户已填内容。
function DraftForm({project,draft,setDraft,onCancel,committed}:{project:string;draft:CloseoutDraft;setDraft:(draft:CloseoutDraft)=>void;onCancel:()=>void;committed:(id:string)=>void}){
  const [text,setText]=useState(initial),[excluded,setExcluded]=useState<string[]>([])
  const [complete,setComplete]=useState(false),[confirmed,setConfirmed]=useState(false)
  const [preview,setPreview]=useState<{value:CloseoutPreview;stamp:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [formBusy,setFormBusy]=useState(false)
  const key={project_id:project,phase_id:draft.phase_id}
  const payload:CloseoutDecision={...key,...text,source_revision:draft.source_revision,excluded_task_ids:excluded,close_as_complete:complete,confirmed}
  const dirty=JSON.stringify({text,excluded,complete,confirmed})!==JSON.stringify({text:initial,excluded:[],complete:false,confirmed:false})
  usePageNavigationBlock(dirty,busy||formBusy)
  const stamp=JSON.stringify({...payload,confirmed:false}),currentPreview=preview?.stamp===stamp?preview.value:null
  async function render(){
    setBusy(true);setError('');setConfirmed(false);setPreview(null)
    try{setPreview({value:unwrap(await window.projectHub.closeout.preview(payload)),stamp})}
    catch(e){setError(String(e))}finally{setBusy(false)}
  }
  async function latest(){return unwrap(await window.projectHub.closeout.draft(key))}
  function apply(next:CloseoutDraft){
    setDraft(next);setExcluded(old=>old.filter(id=>next.tasks.some(task=>task.id===id)));setConfirmed(false);setPreview(null);setError('')
  }
  async function regenerate(){
    setBusy(true);setError('')
    try{apply(await latest())}catch(e){setError(String(e))}finally{setBusy(false)}
  }
  // 只恢复填写内容和移出范围的任务；结项勾选、预览和核对确认都要重新操作。
  const localDraft=useFormDraft({scope:[project,'closeout',draft.phase_id??'project'],values:{text,excluded},reference:{source_revision:draft.source_revision},restore:input=>{
    setText(input.text);setExcluded(input.excluded.filter(id=>draft.tasks.some(task=>task.id===id)));setComplete(false);setConfirmed(false);setPreview(null)
  }})
  return <FormPanel draft={localDraft} title={draft.phase_id?'阶段完成记录':'项目结项摘要'} heading="h2" payload={payload} dirtyValues={{text,excluded,complete,confirmed}} onCancel={onCancel} onSaved={async id=>committed(id)}
    disabled={busy||!currentPreview||!confirmed} label="保存时点摘要" save={request_id=>window.projectHub.closeout.save({...payload,request_id})} onStateChange={(_,busy)=>setFormBusy(busy)}
    onConflict={async()=>{const next=await latest();return {title:'重核结项依据',fields:[{label:'来源修订',original:draft.source_revision,latest:next.source_revision},{label:'未验收任务',original:draft.tasks.filter(t=>!t.accepted).map(t=>t.title),latest:next.tasks.filter(t=>!t.accepted).map(t=>t.title)}],apply:()=>apply(next)}}}>
    <p className={s.muted}>来源修订 {draft.source_revision}{draft.previous_id?` · 接续 ${draft.previous_id.slice(0,8)}`:''}</p>
    <fieldset><legend>核对范围与任务状态</legend>
      {draft.tasks.length===0?<p>本范围没有任务。</p>:draft.tasks.map(task=><div key={task.id}>
        <label><input type="checkbox" checked={excluded.includes(task.id)} onChange={e=>{setConfirmed(false);setExcluded(old=>e.target.checked?[...old,task.id]:old.filter(id=>id!==task.id))}}/> 移出范围或延期：{task.title} · {taskStatusLabels[task.status]}{task.accepted?'':' · 未验收'}</label>
      </div>)}
    </fieldset>
    <p className={s.pre}>未解决问题：{draft.issues.map(i=>i.title).join('、')||'无已登记'}。待处理需求：{draft.pending_requirements.map(i=>i.title).join('、')||'无已登记'}。</p>
    {(Object.keys(notes) as (keyof typeof notes)[]).map(key=>{
      const multiline=!key.startsWith('delivery_')
      const required=excluded.length>0&&(key==='scope_notes'||key==='follow_up')
      return <TextField key={key} label={notes[key]+(required?'（必填）':'')} value={text[key]} onChange={value=>{setConfirmed(false);setText(old=>({...old,[key]:value}))}} multiline={multiline} maxLength={multiline?10000:300} required={required}/>
    })}
    <label><input type="checkbox" checked={complete} onChange={e=>{setConfirmed(false);setComplete(e.target.checked)}}/> 确认本次范围已结项（范围内仍有未验收任务时只保存未完成）</label>
    <div className={s.actions}><button type="button" className={s.secondary} disabled={busy} onClick={()=>void render()}>预览 Markdown</button><button type="button" className={s.link} disabled={busy} onClick={()=>void regenerate()}>重新生成并核对</button></div>
    {error&&<p role="alert" className={s.error}>{error}</p>}
    {currentPreview&&<><h3>摘要预览 · {outcomeLabel[currentPreview.outcome]}</h3><pre className={s.pre}>{currentPreview.body}</pre>
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 已核对交付范围、未验证事项及遗留安排</label></>}
  </FormPanel>
}
