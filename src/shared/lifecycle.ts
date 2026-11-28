import { z } from 'zod'
import type { Result } from './contracts'
import type { IdResult, Task } from './projects'
export const taskKey = z.object({project_id:z.uuid(), task_id:z.uuid()}).strict()
export const snapshotInput = taskKey.extend({request_id:z.uuid(),expected_revision:z.number().int().positive(),body:z.string().min(1).max(150000).refine(body=>body.trim().length>0,'交接正文不能为空')}).strict()
export const snapshotKey = taskKey.extend({snapshot_id:z.uuid()}).strict()
export const referenceKey = taskKey.extend({execution_id:z.uuid(),verification_id:z.uuid()}).strict()
const verification = z.object({
 method:z.enum(['TEST','BUILD','MANUAL']), scope:z.string().trim().min(1).max(5000), command:z.string().trim().max(5000).default(''),
 state:z.string().trim().min(1).max(5000), passed:z.boolean(), covers_scope:z.boolean().default(false),
 notes:z.string().trim().min(1).max(10000), references:z.string().trim().max(10000).default(''), resolves:z.array(z.uuid()).max(100).default([]),
}).strict()
const acceptance = z.object({passed:z.boolean(),notes:z.string().trim().min(1).max(10000),verification_ids:z.array(z.uuid()).max(100).default([])}).strict()
export const recordInput = taskKey.extend({
 request_id:z.uuid(),expected_revision:z.number().int().positive(),execution_id:z.uuid().nullable().default(null),
 execution:z.object({actor:z.string().trim().min(1).max(200),outcome:z.enum(['SUCCESS','FAILED','INTERRUPTED']),summary:z.string().trim().min(1).max(20000),state:z.string().trim().min(1).max(5000),snapshot_id:z.uuid().nullable().default(null)}).strict().nullable().default(null),
 verification:verification.nullable().default(null),acceptance:acceptance.nullable().default(null),
}).strict()
export interface Snapshot {id:string;project_id:string;task_id:string;created_at:string;template_version:string;body:string}
export type ExecutionOutcome='SUCCESS'|'FAILED'|'INTERRUPTED'
export const executionOutcomeLabels:Record<ExecutionOutcome,string>={SUCCESS:'成功',FAILED:'失败',INTERRUPTED:'中断'}
export interface Execution {id:string;project_id:string;task_id:string;work_epoch:number;actor:string;outcome:ExecutionOutcome;summary:string;state:string;snapshot_id:string|null;created_at:string}
export interface Verification {id:string;execution_id:string;method:string;scope:string;command:string;state:string;passed:number;covers_scope:number;notes:string;references:string;created_at:string;resolved_by:string|null}
export interface Acceptance {id:string;execution_id:string;passed:number;notes:string;verification_ids:string;created_at:string}
type TaskKey = z.input<typeof taskKey>
type EvidenceKey = TaskKey & {verification_id:string}
type ExecutionKey = TaskKey & {execution_id:string}
export interface GitCapture {id:string;work_epoch:number;capture_kind:'BEFORE_EXECUTION'|'EXECUTION'|'VERIFICATION';execution_id:string|null;verification_id:string|null;baseline_snapshot_id:string|null;repository_kind:string;branch:string|null;commit_hash:string|null;dirty:number|null;checked_at:string;files_json:string;summary_json:string;message:string}
export interface CommitLink {id:string;execution_id:string;commit_hash:string;note:string;linked_at:string}
export interface VerificationRelation {id:string;execution_id:string;verification_id:string;related_verification_id:string;relation_kind:'DUPLICATE'|'SUPPLEMENT';note:string;created_at:string}
export interface FileSample {status:string;sha256:string|null;size_bytes:number|null;modified_at:string|null;checked_at:string}
export interface FileFingerprint extends FileSample {id:string;execution_id:string;verification_id:string;relative_path:string}
export type ReviewDecision = 'UNRELATED'|'NEEDS_REVERIFY'
export interface GitReview extends IdResult {decision:ReviewDecision;note:string;created_at:string}
export interface GitObservation {kind:'CHANGED'|'UNCHANGED'|'UNKNOWN';message:string;token:string|null;reviewed:GitReview|null;current:{kind:string;commit:string|null;branch:string|null;dirty:boolean|null;checked_at:string;files:{path:string;status:string}[];summary:{files:number;truncated:boolean}}}
export interface GitComparison {message:string;diff:{before_commit:string;after_commit:string;truncated:boolean;stats:{files:number;insertions:number;deletions:number};files:{path:string;insertions:number;deletions:number;binary:boolean}[]}|null}
export interface CoverageSummary { work_epoch:number; execution_id:string|null; task_scope:string; declared_scopes:{id:string;scope:string;passed:0|1;covers_scope:0|1}[]; full_pass_ids:string[]; unresolved_failure_ids:string[]; ready:boolean; missing:string[] }
export interface FlowDetail {coverage?:CoverageSummary;task:Task;snapshots:Snapshot[];executions:Execution[];verifications:Verification[];acceptances:Acceptance[];git_evidence?:GitCapture[];execution_commits?:CommitLink[];verification_relations?:VerificationRelation[];file_fingerprints?:FileFingerprint[]}
export const recordReceiptInput=z.object({project_id:z.uuid(),task_id:z.uuid(),request_id:z.uuid()}).strict()
export interface RecordReceipt {id:string;execution_id:string;verification_id:string|null;acceptance_id:string|null;task_revision:number|null}
// 独立于登记提交：只发送核对所需的草稿，不携带人工验收、回执或证据文件。
export type EvidenceCheckInput = TaskKey & {
  retrieved_context?:import('./memory').RetrievedContextSelection[]
  expected_revision:number
  execution_id:string|null
  execution:Pick<Execution,'actor'|'outcome'|'summary'|'state'>|null
  verification:Pick<Verification,'scope'|'command'|'notes'|'references'> & {
    method:'TEST'|'BUILD'|'MANUAL'; passed:boolean; covers_scope:boolean
  }
}
export interface EvidenceCheckResult {
  verdict:'PASS'|'GAP'|'INSUFFICIENT_EVIDENCE'
  summary:string
  covered_items:string[]
  missing_edges:{item:string;reason:string;severity:'HIGH'|'MEDIUM'|'LOW'}[]
  risk_warnings:string[]
  suggested_commands:string[]
  usage:{model:string;input_tokens:number;output_tokens:number;latency_ms:number;schema_retried:boolean}
}
export interface FlowAPI {
  checkEvidence(input:EvidenceCheckInput):Promise<Result<EvidenceCheckResult>>
 detail(input:z.input<typeof taskKey>):Promise<Result<FlowDetail>>
 draft(input:z.input<typeof taskKey>):Promise<Result<string>>
 saveSnapshot(input:z.input<typeof snapshotInput>):Promise<Result<IdResult>>
 copySnapshot(input:z.input<typeof snapshotKey>):Promise<Result<null>>
 copyReferences(input:z.input<typeof referenceKey>):Promise<Result<null>>
 exportSnapshot(input:z.input<typeof snapshotKey>):Promise<Result<boolean>>
 record(input:z.input<typeof recordInput>):Promise<Result<RecordReceipt>>
 recordReceipt(input:z.input<typeof recordReceiptInput>):Promise<Result<RecordReceipt>>
 saveGitBaseline(input:TaskKey & {request_id:string;expected_revision:number}):Promise<Result<IdResult>>
 compareGit(input:ExecutionKey):Promise<Result<GitComparison>>
 linkCommit(input:ExecutionKey & {request_id:string;commit_hash:string;note?:string}):Promise<Result<IdResult>>
 relateVerification(input:EvidenceKey & {request_id:string;execution_id:string;related_verification_id:string;relation_kind:'DUPLICATE'|'SUPPLEMENT';note:string}):Promise<Result<IdResult>>
 observeGit(input:EvidenceKey):Promise<Result<GitObservation>>
 reviewGit(input:EvidenceKey & {request_id:string;observation_token:string;decision:ReviewDecision;note:string}):Promise<Result<GitReview>>
 pickFingerprint(input:EvidenceKey & {request_id:string}):Promise<Result<IdResult|null>>
 recheckFingerprint(input:TaskKey & {fingerprint_id:string}):Promise<Result<{kind:'CHANGED'|'UNCHANGED'|'UNAVAILABLE'|'NO_BASELINE';current:FileSample}>>
}
