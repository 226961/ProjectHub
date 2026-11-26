import {describe,expect,it} from 'vitest'
import {historyQuery,pendingAcceptanceQuery} from '../src/shared/history'
import {changeFilters,defaultFilters,filtersToQuery,createLatestRead} from '../src/renderer/history/query'
describe('B2 query contracts and UI state',()=>{
 it('sets 50-row defaults, caps pages and rejects malformed dates and outcomes',()=>{
  expect(historyQuery.parse({})).toMatchObject({page:1,page_size:50,keyword:''})
  for(const q of [{page:0},{page:1.5},{page_size:101},{outcome:'OTHER'},{from_time:'yesterday'},{sql:'DROP TABLE tasks'}])expect(historyQuery.safeParse(q).success).toBe(false)
  expect(pendingAcceptanceQuery.safeParse({outcome:'FAILED'}).success).toBe(false)
 })
 it('resets paging and task on project change without changing the other tab state',()=>{
  const prior={...defaultFilters,page:3,project_id:'old',task_id:'task',keyword:'文字'}
  expect(changeFilters(prior,{keyword:'新文字'})).toMatchObject({page:1,task_id:'task'})
  expect(changeFilters(prior,{project_id:'new'})).toMatchObject({page:1,task_id:'',keyword:'文字'})
  expect(prior.page).toBe(3)
 })
 it('converts local inclusive dates to a half-open UTC range and rejects invalid ranges',()=>{
  const q=filtersToQuery({...defaultFilters,from_date:'2026-11-11',to_date:'2026-11-11'},'executions')
  const start=new Date(2026,10,11),end=new Date(2026,10,12)
  expect(q.from_time).toBe(start.toISOString());expect(q.to_time).toBe(end.toISOString())
  expect(()=>filtersToQuery({...defaultFilters,from_date:'2026-11-12',to_date:'2026-11-11'},'executions')).toThrow()
  expect(()=>filtersToQuery({...defaultFilters,from_date:'2026-02-30'},'executions')).toThrow()
  expect(filtersToQuery({...defaultFilters,outcome:'FAILED'},'pending')).not.toHaveProperty('outcome')
 })
 it('ignores late success and failure, supports retry, and stops publications on unmount',async()=>{
  const states:unknown[]=[];const reader=createLatestRead<string>(s=>states.push(s))
  let resolve!:(value:string)=>void;let reject!:(reason:Error)=>void
  const old=reader.run(()=>new Promise<string>(ok=>{resolve=ok}));await reader.run(async()=> 'new');resolve('old');await old
  expect(states.at(-1)).toEqual({loading:false,data:'new',error:''})
  const failed=reader.run(()=>new Promise<string>((_,no)=>{reject=no}));await reader.run(async()=> 'latest');reject(new Error('late failure'));await failed
  expect(states.at(-1)).toEqual({loading:false,data:'latest',error:''})
  await reader.run(async()=>{throw new Error('存储失败')});expect(states.at(-1)).toEqual({loading:false,data:null,error:'存储失败'})
  await reader.run(async()=> 'retry');expect(states.at(-1)).toEqual({loading:false,data:'retry',error:''})
  const disposed=reader.run(()=>new Promise<string>(ok=>{resolve=ok}));reader.stop();const count=states.length;resolve('disposed');await disposed;expect(states).toHaveLength(count)
 })
})
