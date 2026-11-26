import {describe,expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {ExecutionHistoryLayout} from '../src/renderer/lifecycle/ExecutionHistoryLayout'
import type {Execution} from '../src/shared/lifecycle'
import type {Task} from '../src/shared/projects'

const task={id:'task',project_id:'project',title:'任务',work_epoch:2,current_execution_id:'current'} as Task
const execution=(id:string,work_epoch:number,created_at:string,overrides:Partial<Execution>={}):Execution=>({id,work_epoch,created_at,project_id:'project',task_id:'task',actor:'执行人',outcome:'SUCCESS',summary:`摘要 ${id}`,state:'状态',snapshot_id:null,...overrides})
const records=[execution('newest',2,'2026-11-23'),execution('current',2,'2026-11-22'),execution('old',1,'2026-11-21')]
const render=(props:Partial<Parameters<typeof ExecutionHistoryLayout>[0]>={})=>renderToStaticMarkup(<ExecutionHistoryLayout task={task} executions={records} renderExecution={e=><p>来源 {e.id}</p>} {...props}/> )

describe('执行历史布局',()=>{
 it('按任务筛选并按 ID 初始选中当前执行，而非同轮最新执行',()=>{
  const html=render({executions:[...records,execution('foreign',9,'2026-11-24',{task_id:'other'}),execution('foreign-project',9,'2026-11-24',{project_id:'other'})]})
  expect(html).toContain('第 2 轮 · 当前执行 · 成功')
  expect(html).toContain('第 2 轮 · 同轮其他执行 · 成功')
  expect(html).toContain('第 1 轮 · 旧轮执行 · 成功')
  expect(html).toContain('id="execution-current"')
  expect(html).toContain('来源 current')
  expect(html).not.toContain('foreign')
  expect(html.match(/data-execution-id=/g)).toHaveLength(1)
 })
 it('指定历史执行精确定位，证据只来自该执行',()=>{
  const html=render({targetExecutionId:'old'})
  expect(html).toContain('id="execution-old"')
  expect(html).toContain('来源 old')
  expect(html).not.toContain('来源 current')
  expect(html).toContain('证据来源与记录详情')
  expect(html).toContain('对照上一轮')
 })
 it.each(['missing','foreign'])('目标 %s 缺失或归属不符时明确提示且不回落',targetExecutionId=>{
  const html=render({targetExecutionId,executions:[...records,execution('foreign',2,'2026-11-23',{project_id:'other'})]})
  expect(html).toContain('目标执行不存在或不属于该任务')
  expect(html).toContain('不会改为显示最新执行')
  expect(html).not.toContain('data-execution-id=')
  expect(html).not.toContain('来源 newest')
 })
 it('第一轮和空历史均可在 Node SSR 渲染',()=>{
  const first=render({task:{...task,work_epoch:1,current_execution_id:'old'},executions:[records[2]!]})
  expect(first).toContain('第 1 轮 · 当前执行')
  expect(first).toContain('id="execution-old"')
  expect(render({executions:[]})).toContain('尚无执行记录')
 })
 it('当前执行缺失时不伪造当前执行',()=>{
  const html=render({task:{...task,current_execution_id:'absent'}})
  expect(html).toContain('当前执行 absent 不存在')
  expect(html).not.toContain('第 2 轮 · 当前执行 ·')
 })
 it('转义执行内容并使用 slot 传递原始执行',()=>{
  const record=execution('x',1,'2026',{summary:'<script>坏内容</script>'})
  const html=render({task:{...task,work_epoch:1,current_execution_id:'x'},executions:[record],renderExecution:e=><span>状态 {e.state}</span>})
  expect(html).toContain('&lt;script&gt;坏内容&lt;/script&gt;')
  expect(html).not.toContain('<script>')
  expect(html).toContain('状态 状态')
 })
})
