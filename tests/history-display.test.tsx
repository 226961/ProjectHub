import {describe, expect, it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {ProjectView} from '../src/renderer/projects/ProjectView'
import type {HistoryEntry, ProjectDetail} from '../src/shared/projects'
import {actionSummary,taskProgress} from './fixtures/task-progress'

const time='2026-11-11T06:24:43.377Z'
const phase={id:'00fcbe8a-f84f-4b24-9036-0c205ceb3f74',project_id:'project',name:'阶段 A：个人可用版（V0.1）',goal:'建立本地项目管理工具。\n历史结论：已按限定范围验收。\n依据：docs/history/stage-a-final/阶段A实施与验收清单.md。',position:0,revision:1,created_at:time,updated_at:time}
const detail:ProjectDetail={action_summary:actionSummary(),project:{id:'project',name:'ProjectHub',directory:null,goal:'保持主线',tech_stack:'React',version:'0.1.0',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:1,created_at:time,updated_at:time},phases:[phase],tasks:[],requirements:[],history:[],progress:taskProgress(),phase_progress:{[phase.id]:taskProgress()},unassigned_progress:taskProgress(),pending_acceptance_task_ids:[]}
function render(before:unknown, after:unknown, overrides:Partial<HistoryEntry>={}) {
 const entry:HistoryEntry={id:'event',project_id:'project',entity_type:'phase',entity_id:phase.id,action:before===null?'phase.created':'phase.updated',before_json:before===null?null:JSON.stringify(before),after_json:after===null?null:JSON.stringify(after),reason:'',request_id:'request',created_at:time,...overrides}
 const html=renderToStaticMarkup(<ProjectView section="resources" detail={{...detail,history:[entry]}} onEdit={()=>{}} onRefresh={()=>{}} />)
 const history=html.slice(html.indexOf('aria-label="操作历史"'))
 const human=history.split('<summary>查看原始记录（JSON）</summary>')[0]!
 return {html:history,human,entry}
}

describe('human-readable project operation history',()=>{
 it('renders the supplied phase record as Chinese fields and multiline text, not raw JSON',()=>{
  const {html,human}=render(null,phase)
  expect(human).toContain('<dt>阶段名称</dt>')
  expect(human).toContain('<dt>阶段目标</dt>')
  expect(human).toContain('<dt>阶段顺序</dt>')
  expect(human).toContain(phase.goal)
  expect(human).not.toContain('\\n')
  expect(human).not.toContain(phase.id)
  expect(human).not.toContain('&quot;project_id&quot;')
  expect(human).toContain(new Date(time).toLocaleString('zh-CN',{hour12:false}))
  expect(human).toContain('新增内容')
  expect(html).toContain('<summary>查看原始记录（JSON）</summary>')
  expect(html).toContain(phase.id)
  expect(html).toContain('这是项目操作记录，不是 Git 提交历史')
 })

 it('shows only changed fields with explicit before/after labels and keeps the historical subject',()=>{
  const {human}=render(phase,{...phase,goal:'新的阶段目标',revision:2,updated_at:'2026-11-11T07:00:00.000Z'},{reason:'补充目标边界'})
  expect(human).toContain('修改阶段')
  expect(human).toContain(phase.name)
  expect(human).toContain('修改前')
  expect(human).toContain('修改后')
  expect(human).toContain(phase.goal)
  expect(human).toContain('新的阶段目标')
  expect(human).not.toContain('<dt>阶段名称</dt>')
  expect(human).not.toContain('<dt>阶段顺序</dt>')
  expect(human).not.toContain('updated_at')
  expect(human).toContain('补充目标边界')
 })

 it('translates task statuses and priorities without interpreting free text as enums',()=>{
  const {human}=render({title:'任务标题',status:'PLANNED',priority:1},{title:'任务标题',status:'VERIFIED',priority:0,description:'ACTIVE'},{entity_type:'task',action:'task.updated'})
  expect(human).toContain('计划中')
  expect(human).toContain('已验证')
  expect(human).toContain('<dt>优先级</dt>')
  expect(human).toContain('>高<')
  expect(human).toContain('>中<')
  expect(human).toContain('ACTIVE')
 })

 it('uses requirement-specific status names and distinguishes acceptance booleans from task criteria',()=>{
  const requirement=render({status:'NEW'},{status:'DEFERRED'},{entity_type:'requirement',action:'requirement.status'})
  expect(requirement.human).toContain('待处理')
  expect(requirement.human).toContain('已搁置')
  const execution=render({status:'IMPLEMENTED'},{status:'VERIFIED',acceptance:false},{entity_type:'task',action:'execution.recorded'})
  expect(execution.human).toContain('<dt>人工验收</dt>')
  expect(execution.human).toContain('不通过')
  expect(execution.human).not.toContain('已验收')
 })

 it('retains zero, false, blank, null and missing values distinctly',()=>{
  const {human}=render({goal:'之前',position:1,extra:'旧值'},{goal:'',position:0,extra:null,enabled:false})
  expect(human).toContain('未填写')
  expect(human).toContain('未设置')
  expect(human).toContain('未记录')
  expect(human).toContain('>0<')
  expect(human).toContain('>否<')
 })

 it('renders project tag arrays stored as JSON strings as readable tags',()=>{
  const {human}=render(null,{name:'带标签项目',tags:'["本地","个人工具"]'},{entity_type:'project',action:'project.created'})
  expect(human).toContain('<dt>标签</dt>')
  expect(human).toContain('本地、个人工具')
  expect(human).not.toContain('[&quot;本地&quot;')
 })

 it('names mainline references without confusing a current name with a historical name',()=>{
  const {human}=render({phase_id:null,task_id:null},{phase_id:phase.id,task_id:'missing-task-reference'},{entity_type:'project',action:'mainline.changed'})
  expect(human).toContain('<dt>当前阶段</dt>')
  expect(human).toContain('<dt>关注任务</dt>')
  expect(human).toContain(`${phase.name}（当前名称）`)
  expect(human).toContain('任务标识：missing-task-reference')
  expect(human).not.toContain(phase.id)
 })

 it.each(['{"broken":', '[1,2]', '"old format"'])('does not crash or discard unsupported legacy content: %s',value=>{
  const {html,human}=render(null,null,{after_json:value})
  expect(human).toContain('无法按字段展示')
  expect(html).toContain('<summary>查看原始记录（JSON）</summary>')
  expect(human).not.toContain('暂无业务字段变化')
 })

 it('does not discard unknown fields and escapes user-provided markup',()=>{
  const {html,human}=render(null,{name:'<script>alert(1)</script>',future_field:'<img src=x onerror=alert(1)>'})
  expect(human).toContain('其他字段（future_field）')
  expect(human).toContain('&lt;script&gt;')
  expect(html).not.toContain('<script>')
  expect(html).not.toContain('<img src=x')
 })

 it('makes metadata-only changes explicit and keeps raw data collapsed',()=>{
  const {html,human}=render(phase,{...phase,revision:2,updated_at:'2026-11-11T07:00:00.000Z'})
  expect(human).toContain('业务字段未变化')
  expect(html).toMatch(/<details[^>]*><summary>查看原始记录（JSON）/)
  expect(html).not.toMatch(/<details[^>]*open[^>]*><summary>查看原始记录（JSON）/)
 })
})

it('orders familiar fields for reading instead of inheriting JSON key order',()=>{
 const {human}=render(null,{goal:'较长的目标正文',position:0,name:'阶段 A'})
 expect(human.indexOf('<dt>阶段名称</dt>')).toBeLessThan(human.indexOf('<dt>阶段目标</dt>'))
})
