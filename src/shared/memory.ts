import {z} from 'zod'
import type {Result} from './contracts'
import type {IdResult} from './projects'

const text=z.string().trim().max(10000).default('')
export const memoryFields=z.object({constraints:text,key_directories:text,run_entry:text,data_location:text,next_step:text}).strict()
export const memoryQuery=z.object({project_id:z.uuid()}).strict()
export const saveMemoryInput=memoryQuery.extend({request_id:z.uuid(),expected_revision:z.number().int().positive().nullable().default(null),data:memoryFields}).strict()
const edit={request_id:z.uuid(),id:z.uuid().nullable().default(null),expected_revision:z.number().int().positive().nullable().default(null)}
export const issueFields=z.object({title:z.string().trim().min(1).max(150),details:text,resolved:z.boolean().default(false)}).strict()
export const saveIssueInput=memoryQuery.extend({...edit,data:issueFields}).strict()
export const sessionFields=z.object({title:z.string().trim().min(1).max(150),agent:z.string().trim().max(200).default(''),summary:text,reference:z.string().max(10000).default(''),task_id:z.uuid().nullable().default(null),snapshot_id:z.uuid().nullable().default(null)}).strict()
export const saveSessionInput=memoryQuery.extend({...edit,data:sessionFields}).strict()
export const sessionQuery=memoryQuery.extend({keyword:z.string().trim().max(1000).default('')}).strict()
export const sessionKey=memoryQuery.extend({session_id:z.uuid()}).strict()
export const contextKey=memoryQuery.extend({snapshot_id:z.uuid()}).strict()
export const contextDraft=z.object({body:z.string().min(1).max(150000),generated_at:z.iso.datetime({offset:true}),source_refs:z.array(z.string().max(1000)).max(1000),source_revision:z.number().int().positive()}).strict()
export const saveContextInput=memoryQuery.extend({request_id:z.uuid(),expected_revision:z.number().int().positive(),draft:contextDraft}).strict()
export type MemoryFields=z.infer<typeof memoryFields>
export interface ProjectMemory extends MemoryFields {project_id:string;revision:number;created_at:string;updated_at:string}
export interface MemoryIssue {id:string;project_id:string;title:string;details:string;resolved:number;revision:number;created_at:string;updated_at:string}
export interface SessionIndex {id:string;project_id:string;title:string;agent:string;summary:string;reference:string;task_id:string|null;snapshot_id:string|null;revision:number;created_at:string;updated_at:string}
export interface MemoryRevision extends ProjectMemory {}
export interface MemoryDetail {memory:ProjectMemory|null;issues:MemoryIssue[];revisions:MemoryRevision[]}
export type ContextDraft=z.infer<typeof contextDraft>
export interface ContextSnapshot extends ContextDraft {id:string;project_id:string;created_at:string}
export interface MemoryAPI {
 detail(input:z.input<typeof memoryQuery>):Promise<Result<MemoryDetail>>
 save(input:z.input<typeof saveMemoryInput>):Promise<Result<IdResult>>
 saveIssue(input:z.input<typeof saveIssueInput>):Promise<Result<IdResult>>
 sessions(input:z.input<typeof sessionQuery>):Promise<Result<SessionIndex[]>>
 saveSession(input:z.input<typeof saveSessionInput>):Promise<Result<IdResult>>
 copySessionReference(input:z.input<typeof sessionKey>):Promise<Result<null>>
}
export interface RetrievedContextItem {doc_id:number;source_type:'memory'|'issue'|'decision'|'task'|'snapshot';source_id:string;content_hash:string;title:string;content:string;score:number;bm25_rank:number|null;vector_rank:number|null;truncated:boolean}
export type RetrievedContextSelection=Pick<RetrievedContextItem,'source_type'|'source_id'|'content_hash'>
/** 空检索列表也要给本地草稿提供完整元素形状，避免重载时丢失字段校验。 */
export function emptyRetrievedContextItem():RetrievedContextItem {
 return {doc_id:0,source_type:'memory',source_id:'',content_hash:'',title:'',content:'',score:0,bm25_rank:null,vector_rank:null,truncated:false}
}
export interface ContextRetrievalResult {items:RetrievedContextItem[];used_tokens:number;token_budget:number;usage:{mode:'HYBRID'|'BM25_ONLY';embedding_model:string|null;embedded_count:number;input_tokens:number;latency_ms:number;fallback_reason:string|null}}
export interface ContextAPI {
 draft(input:z.input<typeof memoryQuery>):Promise<Result<ContextDraft>>
 retrieve(input:{project_id:string;query:string;task_id?:string;allow_remote_embedding:boolean;token_budget?:number;top_k?:number;source_types?:('memory'|'issue'|'decision'|'task'|'snapshot')[]}):Promise<Result<ContextRetrievalResult>>
 save(input:z.input<typeof saveContextInput>):Promise<Result<IdResult>>
 list(input:z.input<typeof memoryQuery>):Promise<Result<ContextSnapshot[]>>
 detail(input:z.input<typeof contextKey>):Promise<Result<ContextSnapshot>>
 copy(input:z.input<typeof contextKey>):Promise<Result<null>>
 export(input:z.input<typeof contextKey>):Promise<Result<boolean>>
}
