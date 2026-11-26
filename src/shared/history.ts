import {z} from 'zod'
import type {Result} from './contracts'
import type {Execution} from './lifecycle'
import {taskStatuses,type Task,type TaskStatus} from './projects'
const fields={
 project_id:z.uuid().nullable().optional(),task_id:z.uuid().nullable().optional(),
 keyword:z.string().trim().max(1000).default(''),
 from_time:z.iso.datetime({offset:true}).nullable().optional(),to_time:z.iso.datetime({offset:true}).nullable().optional(),
 page:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),page_size:z.number().int().min(1).max(100).default(50),
}
const validRange=(q:{from_time?:string|null;to_time?:string|null})=>!q.from_time||!q.to_time||Date.parse(q.from_time)<Date.parse(q.to_time)
export const historyQuery=z.object({...fields,outcome:z.enum(['SUCCESS','FAILED','INTERRUPTED']).nullable().optional()}).strict().refine(validRange,'结束时间必须晚于开始时间')
export const pendingAcceptanceQuery=z.object(fields).strict().refine(validRange,'结束时间必须晚于开始时间')
export const taskSearchQuery=z.object({
 project_id:fields.project_id,phase_id:z.uuid().nullable().optional(),status:z.enum(taskStatuses).nullable().optional(),
 keyword:fields.keyword,page:fields.page,page_size:fields.page_size,
}).strict()
export type HistoryQuery=z.input<typeof historyQuery>
export type PendingAcceptanceQuery=z.input<typeof pendingAcceptanceQuery>
export type TaskSearchQuery=z.input<typeof taskSearchQuery>
export interface HistoryItem extends Execution {project_name:string;task_title:string;task_status:TaskStatus;current_work_epoch:number;current_execution_id:string|null}
export interface TaskSearchItem extends Task {project_name:string;phase_name:string|null}
export interface PageResult<T> {items:T[];total:number;page:number;page_size:number}
export interface HistoryAPI {
 tasks(input:TaskSearchQuery):Promise<Result<PageResult<TaskSearchItem>>>
 executions(input:HistoryQuery):Promise<Result<PageResult<HistoryItem>>>
 pendingAcceptance(input:PendingAcceptanceQuery):Promise<Result<PageResult<HistoryItem>>>
}
