import type { Requirement,RequirementStatus } from './requirements'
import { z } from 'zod'
import type { Result } from './contracts'

const id = z.uuid()
const shortText = z.string().trim().max(1000).default('')
const longText = z.string().trim().max(10000).default('')
const name = z.string().trim().min(1, '名称不能为空').max(100)
export const projectStatuses = ['ACTIVE', 'PAUSED', 'ARCHIVED'] as const
export const taskStatuses = ['PLANNED', 'IN_PROGRESS', 'BLOCKED', 'DEFERRED', 'CANCELLED', 'IMPLEMENTED', 'VERIFIED', 'ACCEPTED'] as const
export type ProjectStatus = typeof projectStatuses[number]
export type TaskStatus = typeof taskStatuses[number]
export const projectStatusLabels: Record<ProjectStatus, string> = { ACTIVE: '进行中', PAUSED: '暂停', ARCHIVED: '已归档' }
export const taskStatusLabels: Record<TaskStatus, string> = { PLANNED: '计划中', IN_PROGRESS: '进行中', BLOCKED: '已阻塞', DEFERRED: '已延期', CANCELLED: '已取消', IMPLEMENTED: '已实现', VERIFIED: '已验证', ACCEPTED: '已验收' }
export const priorityLabels = ['高', '中', '低'] as const
export function priorityLabel(priority: number): string {
  return priorityLabels[priority] ?? ''
}
export const projectFields = z.object({
  name, directory: z.string().trim().min(1).max(1000).nullable().default(null),
  goal: longText, tech_stack: shortText, version: z.string().trim().max(100).default(''),
  tags: z.array(z.string().trim().min(1).max(30)).max(20).default([]),
  priority: z.number().int().min(0).max(2).default(1),
}).strict()
export const phaseFields = z.object({ name, goal: longText, position: z.number().int().min(0).max(100000).default(0) }).strict()
export const taskFields = z.object({
  title: z.string().trim().min(1, '任务标题不能为空').max(150),
  description: longText, scope: longText, non_goals: longText, acceptance: longText,
  phase_id: id.nullable().default(null), priority: z.number().int().min(0).max(2).default(1),
}).strict()
const edit = { request_id: id, id: id.nullable().default(null), expected_revision: z.number().int().positive().nullable().default(null) }
export const projectQuery = z.object({ project_id: id }).strict()
export const saveProjectInput = z.object({ ...edit, data: projectFields }).strict()
export const savePhaseInput = z.object({ ...edit, project_id: id, data: phaseFields, reason: shortText }).strict()
export const saveTaskInput = z.object({ ...edit, project_id: id, data: taskFields, reason: shortText, impact_confirmed:z.boolean().optional(), reopen_confirmed:z.boolean().optional(), reopen_reason:shortText.optional() }).strict()
const change = { request_id: id, project_id: id, expected_revision: z.number().int().positive() }
export const projectStatusInput = z.object({ ...change, status: z.enum(projectStatuses) }).strict()
export const mainlineInput = z.object({ ...change, phase_id: id.nullable(), task_id: id.nullable(), reason: z.string().trim().min(1, '主线调整需要原因').max(1000) }).strict()
export const taskTransitionInput = z.object({ ...change, task_id: id, status: z.enum([...taskStatuses, 'RESUME']), reason: shortText, reopen_confirmed:z.boolean().optional(), reopen_reason:shortText.optional() }).strict()

export type ProjectFields = z.infer<typeof projectFields>
export type PhaseFields = z.infer<typeof phaseFields>
export type TaskFields = z.infer<typeof taskFields>
interface Entity { id: string; revision: number; created_at: string; updated_at: string }
export interface Project extends Entity, ProjectFields { status: ProjectStatus; current_phase_id: string | null; focus_task_id: string | null }
export interface Phase extends Entity, PhaseFields { project_id: string }
export interface Task extends Entity, TaskFields { project_id: string; status: TaskStatus; block_reason: string; resume_status: TaskStatus | null; work_epoch: number; current_execution_id: string | null }
export interface HistoryEntry { id: string; project_id: string; entity_type: 'project' | 'phase' | 'task' | 'requirement' | 'decision' | 'memory' | 'issue' | 'session' | 'context'; entity_id: string; action: string; before_json: string | null; after_json: string | null; reason: string; request_id: string; created_at: string }
export interface TaskProgress {
  task_count: number
  regular_task_count: number
  status_counts: Record<TaskStatus, number>
}
export interface ProjectActionSummary {
  memory: {next_step:string;updated_at:string} | null
  blocked_tasks: {id:string;title:string;reason:string;truncated:boolean}[]
  open_issue_count: number
  open_issues: {id:string;title:string;details:string;truncated:boolean}[]
}
export type ProjectRecordTarget = {kind:'task'|'issue';id:string} | {kind:'memory';edit?:boolean}
export type ProjectOpenTarget = ProjectRecordTarget | {kind:'requirements';status:RequirementStatus}
/** 跨页目标落点：目标类型 → 项目页签。首页入口与项目详情共用，新增目标类型只改这一处。 */
export function targetSection(target?:ProjectOpenTarget):'workspace'|'tasks'|'requirements'|'memory'{
 return target?.kind==='memory'||target?.kind==='issue'?'memory':target?.kind==='task'?'tasks':target?.kind==='requirements'?'requirements':'workspace'
}
export interface ProjectSummary extends Project, TaskProgress {
  action_summary: ProjectActionSummary
  phase_count: number
  current_phase_name: string | null
  focus_task_title: string | null
  blocked_count: number
  in_progress_count: number
  new_requirement_count: number
  pending_acceptance_count: number
}
export interface ProjectDetail {
  action_summary: ProjectActionSummary
  project: Project
  phases: Phase[]
  tasks: Task[]
  requirements: Requirement[]
  history: HistoryEntry[]
  progress: TaskProgress
  phase_progress: Record<string, TaskProgress>
  unassigned_progress: TaskProgress
  pending_acceptance_task_ids: string[]
}
export type ProjectTaskAttention = 'BLOCKED' | 'READY' | 'NEEDS_VERIFICATION'
/** 后端待验收 ID 优先；只有当前状态和资格都匹配时才返回任务关注类别。 */
export function taskAttention(task: Pick<Task, 'id' | 'status'>, readyTaskIds: ReadonlySet<string>): ProjectTaskAttention | null {
  if (readyTaskIds.has(task.id)) return 'READY'
  if (task.status === 'IMPLEMENTED' || task.status === 'VERIFIED') return 'NEEDS_VERIFICATION'
  if (task.status === 'BLOCKED') return 'BLOCKED'
  return null
}
export interface IdResult { id: string }
export interface ProjectsAPI {
  list(): Promise<Result<ProjectSummary[]>>
  detail(input: z.input<typeof projectQuery>): Promise<Result<ProjectDetail>>
  saveProject(input: z.input<typeof saveProjectInput>): Promise<Result<IdResult>>
  savePhase(input: z.input<typeof savePhaseInput>): Promise<Result<IdResult>>
  saveTask(input: z.input<typeof saveTaskInput>): Promise<Result<IdResult>>
  setProjectStatus(input: z.input<typeof projectStatusInput>): Promise<Result<IdResult>>
  setMainline(input: z.input<typeof mainlineInput>): Promise<Result<IdResult>>
  transitionTask(input: z.input<typeof taskTransitionInput>): Promise<Result<IdResult>>
  chooseDirectory(): Promise<Result<string | null>>
}
