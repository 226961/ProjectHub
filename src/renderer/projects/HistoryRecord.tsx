import type {HistoryEntry, ProjectDetail} from '../../shared/projects'
import {projectStatusLabels, taskStatusLabels} from '../../shared/projects'
import {requirementStatusLabels} from '../../shared/requirements'
import s from './workspace.module.css'

type Fields=Record<string,unknown>
type Context=Pick<ProjectDetail,'phases'|'tasks'>
const actions:Record<string,string>={
 'memory.created':'建立项目记忆','memory.updated':'修订项目记忆','issue.created':'记录项目问题','issue.updated':'更新项目问题',
 'session.created':'新增会话索引','session.updated':'修改会话索引','context.saved':'保存上下文快照',
 'decision.created':'记录技术决策','decision.updated':'修订技术决策',
 'execution.recorded':'登记执行与验证验收','snapshot.saved':'保存交接快照',
 'git-evidence.baseline':'记录执行前 Git 状态','git-evidence.commit-linked':'关联 Git 提交','git-evidence.verification-related':'追加验证关系注记',
 'git-evidence.reviewed':'记录 Git 变化复核','git-evidence.fingerprint':'保存文件指纹',
 'project.relinked':'重新关联目录','project.created':'注册项目','project.updated':'修改项目','project.status':'项目状态变更',
 'closeout.saved':'保存时点结项摘要',
 'phase.created':'新增阶段','phase.updated':'修改阶段','task.created':'新增任务','task.updated':'修改任务','task.status':'任务状态变更',
 'mainline.changed':'调整主线','mainline.cleared':'清除失效关注',
 'requirement.created':'收集需求','requirement.updated':'编辑需求','requirement.status':'需求状态变更','requirement.converted':'需求转任务',
}
const labels:Record<string,string>={
 constraints:'项目约束',key_directories:'关键目录',run_entry:'运行入口',data_location:'数据位置',next_step:'下一步',
 details:'问题详情',resolved:'已解决',agent:'Agent 名称',reference:'原始引用',generated_at:'生成时间',source_refs:'来源引用',source_revision:'来源修订',
 name:'名称',title:'标题',goal:'目标',description:'说明',scope:'允许修改范围',non_goals:'禁止修改范围',acceptance:'验收条件',
 directory:'本地目录',tech_stack:'技术栈',version:'项目版本',tags:'标签',priority:'优先级',status:'状态',position:'阶段顺序',
 current_phase_id:'当前阶段',phase_id:'所属阶段',focus_task_id:'关注任务',task_id:'关联任务',converted_task_id:'转换后的任务',
 block_reason:'阻塞原因',resume_status:'恢复后状态',work_epoch:'工作轮次',current_execution_id:'当前执行',execution_id:'执行记录',
 snapshot_id:'交接快照',verification_id:'验证记录',verification_ids:'验收依据',resolved_by:'失败复核记录',
 commit_hash:'提交标识',related_verification_id:'关联验证',relative_path:'项目相对路径',decision:'复核结论',kind:'记录类型',
 conclusion:'决策结论',rationale:'决策理由',alternatives:'备选方案',impact:'影响',category:'分类',
 actor:'执行者或工具',outcome:'执行结果',summary:'结果摘要',state:'代码或文档状态',method:'验证方式',command:'检查命令',
 passed:'是否通过',covers_scope:'覆盖全部范围',notes:'结果说明',references:'证据引用',body:'交接正文',template_version:'模板版本',
}
const fieldOrder=new Map(Object.keys(labels).map((key,index)=>[key,index]))
const metadata=new Set(['id','project_id','request_id','revision','created_at','updated_at'])
function lookup(map:Record<string,string>,key:string){return Object.hasOwn(map,key)?map[key]:undefined}
function parse(raw:string|null):{fields:Fields|null;valid:boolean}{
 if(raw===null)return {fields:null,valid:true}
 try {
  const value:unknown=JSON.parse(raw)
  if(value===null)return {fields:null,valid:true}
  if(typeof value==='object' && !Array.isArray(value))return {fields:value as Fields,valid:true}
 } catch { /* Legacy or damaged payloads remain available in the raw view. */ }
 return {fields:null,valid:false}
}
function localTime(value:string){
 const date=new Date(value)
 return Number.isNaN(date.getTime())?'时间未知':date.toLocaleString('zh-CN',{hour12:false})
}
function fieldLabel(key:string,entry:HistoryEntry){
 const entity={project:'项目',phase:'阶段',task:'任务',requirement:'需求',decision:'决策',memory:'项目记忆',issue:'问题',session:'会话',context:'上下文'}[entry.entity_type]
 if(key==='name'||key==='title')return `${entity}${key==='name'?'名称':'标题'}`
 if(key==='goal')return `${entity}目标`
 if(entry.action.startsWith('mainline.')){
  if(key==='phase_id')return '当前阶段'
  if(key==='task_id')return '关注任务'
 }
 if(key==='acceptance' && entry.action==='execution.recorded')return '人工验收'
 return lookup(labels,key)??`其他字段（${key}）`
}
function fieldValue(key:string,value:unknown,entry:HistoryEntry,context?:Context):string{
 if(value===undefined)return '未记录'
 if(value===null)return '未设置'
 if(value==='')return '未填写'
 if(key==='status'||key==='resume_status'){
  const statusLabels=entry.entity_type==='requirement'?requirementStatusLabels:entry.entity_type==='project'?projectStatusLabels:taskStatusLabels
  return lookup(statusLabels,String(value))??String(value)
 }
 if(key==='priority')return lookup({'0':'高','1':'中','2':'低'},String(value))??String(value)
 if(key==='resolved')return value?'已解决':'未解决'
 if(key==='acceptance' && entry.action==='execution.recorded' && typeof value==='boolean')return value?'通过':'不通过'
 if((key==='passed'||key==='covers_scope') && (typeof value==='boolean'||value===0||value===1))return value?'是':'否'
 if(key==='method')return lookup({TEST:'测试',BUILD:'构建',MANUAL:'人工检查'},String(value))??String(value)
 if(key==='outcome')return lookup({SUCCESS:'成功',FAILED:'失败',INTERRUPTED:'中断'},String(value))??String(value)
 if(['phase_id','current_phase_id','task_id','focus_task_id','converted_task_id'].includes(key) && typeof value==='string'){
  const phase=key==='phase_id'||key==='current_phase_id'
  const name=phase?context?.phases.find(p=>p.id===value)?.name:context?.tasks.find(t=>t.id===value)?.title
  // A lookup can only supply today's name, not an unrecorded historical name.
  return name?`${name}（当前名称）`:`${phase?'阶段':'任务'}标识：${value}`
 }
 if(key==='tags'){
  let tags=value
  if(typeof tags==='string'){try{tags=JSON.parse(tags)}catch{/* Keep legacy plain text. */}}
  if(Array.isArray(tags))return tags.length?tags.map(String).join('、'):'无标签'
 }
 if(typeof value==='boolean')return value?'是':'否'
 if(typeof value==='object')return JSON.stringify(value,null,2)
 return String(value)
}
function rawText(raw:string|null){
 if(raw===null)return '无记录'
 try{return JSON.stringify(JSON.parse(raw),null,2)}catch{return raw}
}

export function HistoryRecord({entry,context}:{entry:HistoryEntry;context?:Context}){
 const before=parse(entry.before_json),after=parse(entry.after_json)
 const title=after.fields?.name??after.fields?.title??before.fields?.name??before.fields?.title
 const keys=[...new Set([...Object.keys(after.fields??{}),...Object.keys(before.fields??{})])]
  .filter(key=>!metadata.has(key) && (!before.fields||!after.fields||JSON.stringify(before.fields[key])!==JSON.stringify(after.fields[key])))
  .sort((a,b)=>(fieldOrder.get(a)??Number.MAX_SAFE_INTEGER)-(fieldOrder.get(b)??Number.MAX_SAFE_INTEGER))
 const changed=before.fields!==null && after.fields!==null
 return <details className={s.historyRecord}>
  <summary>{lookup(actions,entry.action)??entry.action}{typeof title==='string' && title?` · ${title}`:''}<time dateTime={entry.created_at} title="记录时间（本地）">{localTime(entry.created_at)}</time></summary>
  {entry.reason&&<p className={s.pre}>变更原因：{entry.reason}</p>}
  <div aria-label="可读变更内容">
   {!before.valid||!after.valid?<p className={s.muted}>此记录无法按字段展示，请展开原始记录查看；原始内容未被修改。</p>:<>
    <p className={s.muted}>{changed?'仅显示发生变化的业务字段。':after.fields?'新增内容':'原有内容'}</p>
    {!keys.length?<p className={s.muted}>业务字段未变化或未记录；标识、版本与时间等信息可展开原始记录查看。</p>:<dl className={s.historyFields}>
     {keys.map(key=><div key={key}><dt>{fieldLabel(key,entry)}</dt><dd>{changed?<div className={s.columns}>
      <div><span className={s.muted}>修改前</span><p>{fieldValue(key,before.fields?.[key],entry,context)}</p></div>
      <div><span className={s.muted}>修改后</span><p>{fieldValue(key,after.fields?.[key],entry,context)}</p></div>
     </div>:<p>{fieldValue(key,(after.fields??before.fields)?.[key],entry,context)}</p>}</dd></div>)}
    </dl>}
   </>}
  </div>
  <details className={s.historyRaw}><summary>查看原始记录（JSON）</summary><div className={s.columns}>
   <div><h3>原始记录 · 修改前</h3><pre>{rawText(entry.before_json)}</pre></div>
   <div><h3>原始记录 · 修改后</h3><pre>{rawText(entry.after_json)}</pre></div>
  </div></details>
 </details>
}
