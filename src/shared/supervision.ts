import type {Result} from './contracts'
import type {IdResult} from './projects'

export type ReminderTarget = 'MAINLINE'|'PHASE'|'TASK'|'TASK_STATUS'|'RESULTS'|'REQUIREMENT'
export interface Reminder {code:string; level:'WARNING'|'INFO'; reason:string; target:ReminderTarget; id:string; at:string}
export interface KeyPath {id:string; label:string; path:string; revision:number}
export interface KeyPathCheck {id:string; revision:number; status:'PRESENT'|'MISSING'|'INACCESSIBLE'|'UNKNOWN'; checked_at:string; absolute:boolean}
export interface SupervisionAPI {
  detail(input:{project_id:string}):Promise<Result<{reminders:Reminder[]; paths:KeyPath[]}>>
  savePath(input:{project_id:string; request_id:string; label:string; path:string; id?:string; expected_revision?:number}):Promise<Result<IdResult>>
  checkPath(input:{project_id:string; id:string}):Promise<Result<KeyPathCheck>>
}
