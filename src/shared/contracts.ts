import type {HistoryAPI} from './history'
import type {MemoryAPI,ContextAPI} from './memory'
import type {DecisionsAPI} from './decisions'
import type {FlowAPI} from './lifecycle'
import type {DataAPI} from './data'
import type { RequirementsAPI } from './requirements'
import type { ProjectsAPI } from './projects'
import type { SupervisionAPI } from './supervision'
import type { CloseoutAPI } from './closeout'
import type { TransferAPI } from './transfer'

export interface EvalReport {
  mode: string
  dataset: string
  sample_count: number
  baseline: { verdict_accuracy: number }
  hybrid: { verdict_accuracy: number }
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: 'INVALID_INPUT' | 'STORAGE_ERROR' | 'CONFLICT' | 'NOT_FOUND' | 'BUSINESS_RULE'; message: string } }
/** 写操作回执查询入参：operation 决定可查范围，归属用于防止跨项目/跨任务读取。 */
export interface MutationReceiptInput {
  operation: 'task.save' | 'requirement.save' | 'memory.issue-save' | 'memory.session-save' | 'snapshot.save' | 'context.save' | 'project.status'
  request_id: string
  project_id: string
  task_id?: string
}
/** 回执返回至少含被写入记录的 id，供回读阶段使用。 */
export interface MutationReceipt { id: string }
export interface SystemStatus {
  appVersion: string
  runtime: 'tauri'
  runtimeVersion: string
  webviewVersion: string | null
  sqliteVersion: string
  schemaVersion: number
  databasePath: string
  packaged: boolean
}
export interface AiCallLogItem {
  id: string
  project_id: string | null
  task_id: string | null
  call_type: 'CHECK_EVIDENCE' | 'RETRIEVE_CONTEXT'
  mode_or_verdict: string | null
  model: string | null
  input_tokens: number
  output_tokens: number
  latency_ms: number
  schema_retried: number
  retrieved_count: number
  success: number
  error_code: string | null
  created_at: string
}
export interface AiObservabilityStats {
  total_calls: number
  success_calls: number
  failed_calls: number
  check_calls: number
  check_first_pass_rate: number
  retrieve_calls: number
  hybrid_calls: number
  bm25_fallback_calls: number
  total_input_tokens: number
  total_output_tokens: number
  avg_latency_ms: number
  recent: AiCallLogItem[]
}
export interface ProjectHubAPI {
  receipts: { read(input: MutationReceiptInput): Promise<Result<MutationReceipt>> }
  memory: MemoryAPI
  context: ContextAPI
  history: HistoryAPI
  decisions: DecisionsAPI
  flow: FlowAPI
  data: DataAPI
  requirements: RequirementsAPI
  supervision: SupervisionAPI
  closeout: CloseoutAPI
  transfer: TransferAPI
  projects: ProjectsAPI
  system: {
    getStatus(): Promise<Result<SystemStatus>>
    getAiStats(input?: { project_id?: string }): Promise<Result<AiObservabilityStats>>
    getEvalReport(): Promise<Result<EvalReport>>
  }
  settings: {
    getStartupNote(): Promise<Result<string>>
    setStartupNote(input: { note: string }): Promise<Result<null>>
  }
}
