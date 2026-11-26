import { z } from 'zod'
import { taskFields, type IdResult } from './projects'
import type { Result } from './contracts'

export const requirementStatuses = ['NEW', 'DEFERRED', 'REJECTED', 'CONVERTED', 'HANDLED'] as const
export type RequirementStatus = typeof requirementStatuses[number]
export const requirementStatusLabels: Record<RequirementStatus, string> = { NEW: '待处理', DEFERRED: '已搁置', REJECTED: '已放弃', CONVERTED: '已转任务', HANDLED: '已处理' }
export const requirementFields = z.object({
  title: z.string().trim().min(1, '需求标题不能为空').max(150),
  description: z.string().trim().max(10000).default(''),
  category: z.string().trim().max(100).default(''),
  priority: z.number().int().min(0).max(2).default(1),
}).strict()
const command = { request_id: z.uuid(), project_id: z.uuid() }
const target = { ...command, requirement_id: z.uuid(), expected_revision: z.number().int().positive() }
export const saveRequirementInput = z.object({ ...command, id: z.uuid().nullable().default(null), expected_revision: z.number().int().positive().nullable().default(null), data: requirementFields }).strict()
export const requirementTransitionInput = z.object({ ...target, status: z.enum(['NEW', 'DEFERRED', 'REJECTED', 'HANDLED']), reason: z.string().trim().max(1000).default('') }).strict().refine(input => input.status !== 'HANDLED' || !!input.reason, { path: ['reason'], message: '已处理需求必须填写处理说明' })
export const convertRequirementInput = z.object({ ...target, data: taskFields }).strict()
export interface Requirement extends z.infer<typeof requirementFields> {
  id: string
  project_id: string
  status: RequirementStatus
  converted_task_id: string | null
  revision: number
  created_at: string
  updated_at: string
}
export interface RequirementsAPI {
  save(input: z.input<typeof saveRequirementInput>): Promise<Result<IdResult>>
  transition(input: z.input<typeof requirementTransitionInput>): Promise<Result<IdResult>>
  convert(input: z.input<typeof convertRequirementInput>): Promise<Result<IdResult>>
}
