import {z} from 'zod'
import type {Result} from './contracts'
import {projectQuery,type IdResult} from './projects'

export const decisionFields=z.object({
 title:z.string().trim().min(1,'决策标题不能为空').max(150),
 conclusion:z.string().trim().min(1,'决策结论不能为空').max(10000),
 rationale:z.string().trim().min(1,'决策理由不能为空').max(10000),
 task_id:z.uuid().nullable().default(null),
 alternatives:z.string().trim().max(10000).default(''),
 impact:z.string().trim().max(10000).default(''),
}).strict()
export const decisionQuery=projectQuery.extend({decision_id:z.uuid()}).strict()
export const saveDecisionInput=projectQuery.extend({
 request_id:z.uuid(),id:z.uuid().nullable().default(null),
 expected_revision:z.number().int().positive().nullable().default(null),data:decisionFields,
}).strict().refine(input=>input.id===null?input.expected_revision===null:input.expected_revision!==null,'新建无需版本；修订必须提供当前版本')
export type DecisionFields=z.infer<typeof decisionFields>
export interface Decision extends DecisionFields {id:string;project_id:string;revision:number;created_at:string;updated_at:string}
export interface DecisionRevision extends DecisionFields {decision_id:string;project_id:string;revision:number;created_at:string}
export interface DecisionDetail {decision:Decision;revisions:DecisionRevision[]}
export interface DecisionsAPI {
 list(input:z.input<typeof projectQuery>):Promise<Result<Decision[]>>
 detail(input:z.input<typeof decisionQuery>):Promise<Result<DecisionDetail>>
 save(input:z.input<typeof saveDecisionInput>):Promise<Result<IdResult>>
}
