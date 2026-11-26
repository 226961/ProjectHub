import type {Result} from './contracts'
import type {ProjectStatus} from './projects'

export type ExportPurpose='SUMMARY'|'DATA'|'PLAN'|'CONTEXT'|'CLOSEOUT'
export type ExportFormat='MARKDOWN'|'JSON'
export type PlanTask={title:string;description:string;scope:string;non_goals:string;acceptance:string;priority:number}
export type PlanPhase={name:string;goal:string;tasks:PlanTask[]}
export interface PlanPreview {
  token:string;project_id:string;project_name:string;project_status:ProjectStatus;revision:number
  filename:string;content_hash:string;duplicate:boolean;task_count:number
  plan:{phases:PlanPhase[];tasks:PlanTask[]};warnings:string[]
}
export interface PlanReceipt {id:string;project_id:string;phase_ids:string[];task_ids:string[];duplicate:boolean}
export interface TransferAPI {
  export(input:{project_id:string;purpose:ExportPurpose;format:ExportFormat;record_id?:string}):Promise<Result<boolean>>
  pick(input:{project_id:string}):Promise<Result<PlanPreview|null>>
  confirm(input:{project_id:string;token:string;request_id:string;expected_revision:number;confirmed:true}):Promise<Result<PlanReceipt>>
  receipt(input:{project_id:string;request_id:string}):Promise<Result<PlanReceipt>>
}
