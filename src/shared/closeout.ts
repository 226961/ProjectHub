import type {Result} from './contracts'
import type {TaskStatus} from './projects'

export type CloseoutScope={project_id:string;phase_id:string|null}
export type CloseoutOutcome='COMPLETE'|'INCOMPLETE'
export interface CloseoutDraft {
  phase_id:string|null
  source_revision:number
  previous_id:string|null
  tasks:{id:string;title:string;status:TaskStatus;accepted:boolean}[]
  issues:{id:string;title:string}[]
  pending_requirements:{id:string;title:string}[]
}
export interface CloseoutDecision extends CloseoutScope {
  source_revision:number
  excluded_task_ids:string[]
  scope_notes:string
  delivery_version:string
  delivery_commit:string
  delivery_form:string
  references:string
  unverified:string
  follow_up:string
  close_as_complete:boolean
  confirmed:boolean
}
export interface CloseoutPreview {outcome:CloseoutOutcome;body:string}
export interface CloseoutRecord extends CloseoutPreview {id:string;phase_id:string|null;previous_id:string|null;source_revision:number;created_at:string}
export interface CloseoutAPI {
  draft(input:CloseoutScope):Promise<Result<CloseoutDraft>>
  preview(input:CloseoutDecision):Promise<Result<CloseoutPreview>>
  save(input:CloseoutDecision&{request_id:string}):Promise<Result<{id:string;outcome:CloseoutOutcome}>>
  list(input:{project_id:string}):Promise<Result<CloseoutRecord[]>>
}
