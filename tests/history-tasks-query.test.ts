import {describe,expect,it} from 'vitest'
import * as history from '../src/shared/history'
import * as query from '../src/renderer/history/query'

const project='12345678-1234-4234-8234-123456789abc',phase='12345678-1234-4234-8234-123456789abd'
describe('V03.3 task search query',()=>{
 it('accepts only task filters with safe pagination and all task statuses',()=>{
  expect(history.taskSearchQuery).toBeDefined()
  expect(history.taskSearchQuery.parse({})).toEqual({keyword:'',page:1,page_size:50})
  expect(history.taskSearchQuery.parse({project_id:project,phase_id:phase,status:'CANCELLED',keyword:' 中文 '})).toMatchObject({keyword:'中文',status:'CANCELLED'})
  expect(history.taskSearchQuery.safeParse({project_id:null,phase_id:null,status:null}).success).toBe(true)
  for(const status of ['PLANNED','IN_PROGRESS','BLOCKED','DEFERRED','CANCELLED','IMPLEMENTED','VERIFIED','ACCEPTED'])expect(history.taskSearchQuery.safeParse({status}).success).toBe(true)
  for(const input of [{status:'DONE'},{page:0},{page:1.5},{page:Number.MAX_SAFE_INTEGER+1},{page_size:101},{page_size:null},{project_id:'bad'},{phase_id:'bad'},{keyword:'x'.repeat(1001)},{task_id:phase},{outcome:'SUCCESS'},{from_time:'2026-11-11T00:00:00Z'},{sql:'DROP TABLE tasks'}])expect(history.taskSearchQuery.safeParse(input).success).toBe(false)
 })
 it('resets page and phase on project change while preserving status and keyword',()=>{
  expect(query.defaultTaskFilters).toBeDefined()
  const prior={...query.defaultTaskFilters,project_id:project,phase_id:phase,status:'ACCEPTED' as const,keyword:'说明',page:4}
  expect(query.changeTaskFilters(prior,{project_id:''})).toEqual({...prior,project_id:'',phase_id:'',page:1})
  expect(query.changeTaskFilters(prior,{status:'CANCELLED'})).toMatchObject({phase_id:phase,page:1,status:'CANCELLED'})
  expect(prior.page).toBe(4)
 })
 it('emits the fixed task query without execution-only fields',()=>{
  expect(query.taskFiltersToQuery).toBeTypeOf('function')
  expect(query.taskFiltersToQuery({...query.defaultTaskFilters,project_id:project,phase_id:phase,status:'ACCEPTED',keyword:' 说明 ',page:3,page_size:25})).toEqual({project_id:project,phase_id:phase,status:'ACCEPTED',keyword:'说明',page:3,page_size:25})
  expect(query.taskFiltersToQuery(query.defaultTaskFilters)).toEqual({project_id:null,phase_id:null,status:null,keyword:'',page:1,page_size:50})
 })
 it('ignores task results after cancellation, including rejected requests',async()=>{
  const states:query.ReadState<string>[]=[]
  const reader=query.createLatestRead<string>(state=>states.push(state))
  let reject!:(error:Error)=>void
  const old=reader.run(()=>new Promise<string>((_,no)=>{reject=no}))
  reader.cancel()
  await reader.run(async()=> '当前任务页')
  reject(new Error('旧筛选失败'));await old
  expect(states.at(-1)).toEqual({data:'当前任务页',loading:false,error:''})
 })
})
