import {describe,expect,it,vi} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {AttentionQueue,filterQueue,loadQueue,queueCandidates,queueItems} from '../src/renderer/projects/AttentionQueue'
import {Overview} from '../src/renderer/projects/Overview'
import type {ProjectDetail,ProjectSummary,Task} from '../src/shared/projects'
import {actionSummary,taskProgress} from './fixtures/task-progress'

function project(id:string,buckets:Parameters<typeof taskProgress>[0],pending=0):ProjectSummary{
 return {id,name:`项目${id}`,directory:null,goal:'',tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:1,created_at:'',updated_at:'',current_phase_name:null,focus_task_title:null,phase_count:0,...taskProgress(buckets),action_summary:actionSummary(),blocked_count:buckets?.BLOCKED??0,in_progress_count:0,new_requirement_count:0,pending_acceptance_count:pending}
}
function task(projectId:string,id:string,status:Task['status'],updated_at:string,block_reason=''):Task{
 return {id,project_id:projectId,title:`任务${id}`,description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1,status,block_reason,resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at}
}
function detail(p:ProjectSummary,tasks:Task[],ready:string[]=[]):ProjectDetail{
 return {project:p,tasks,pending_acceptance_task_ids:ready,phases:[],requirements:[],history:[],action_summary:actionSummary(),progress:taskProgress(),phase_progress:{},unassigned_progress:taskProgress()}
}

describe('灰绿处置队列',()=>{
 it('首页以处置队列为首屏主体，队列初始加载态无需在渲染期访问 window',()=>{
  expect(renderToStaticMarkup(<Overview projects={[]} onOpen={()=>{}} onCreate={()=>{}}/>)).toContain('处置队列')
  expect(renderToStaticMarkup(<AttentionQueue projects={[]} onOpenTask={()=>{}}/>)).toContain('正在读取项目详情')
 })
 it('按项目及分类预选，不把 VERIFIED 状态视为待验收',()=>{
  const a=project('a',{VERIFIED:2,BLOCKED:1},1),b=project('b',{IMPLEMENTED:1}),empty=project('c',{})
  expect(queueCandidates([a,b,empty],'ALL','READY').map(p=>p.id)).toEqual(['a'])
  expect(queueCandidates([a,b,empty],'b','BLOCKED')).toEqual([])
  const items=queueItems(detail(a,[task('a','ready','VERIFIED','2'),task('a','not-ready','VERIFIED','3'),task('a','blocked','BLOCKED','1','完整原因\n'+ '细节'.repeat(200))],['ready']),'ALL')
  expect(items.map(x=>[x.task.id,x.attention])).toEqual([['ready','READY'],['not-ready','NEEDS_VERIFICATION'],['blocked','BLOCKED']])
  expect(items[2]!.task.block_reason).toBe('完整原因\n'+ '细节'.repeat(200))
 })
 it('两项目按类别和时间稳定排序，跨页不重不漏并可关键词筛选',()=>{
  const a=project('a',{VERIFIED:12},1),b=project('b',{BLOCKED:1})
  const tasks=Array.from({length:12},(_,i)=>task('a',`t${String(i).padStart(2,'0')}`,'VERIFIED',`2026-01-${String(i+1).padStart(2,'0')}`))
  const rows=filterQueue([...queueItems(detail(a,tasks,['t00']),'ALL'),...queueItems(detail(b,[task('b','blocked','BLOCKED','2026-02-01','原因')]),'ALL')],'')
  expect(rows.map(x=>x.attention)).toEqual(['READY',...Array(11).fill('NEEDS_VERIFICATION'),'BLOCKED'])
  const pages=[...rows.slice(0,10),...rows.slice(10,20)].map(x=>`${x.projectId}:${x.task.id}`)
  expect(new Set(pages).size).toBe(13)
  expect(filterQueue(rows,'项目b').map(x=>x.task.id)).toEqual(['blocked'])
 })
 it('项目失败有明确错误，重试后得到真实结果',async()=>{
  const a=project('a',{VERIFIED:1},1),b=project('b',{BLOCKED:1})
  const read=vi.fn(async(id:string)=>id==='a'?{ok:true as const,value:detail(a,[task('a','one','VERIFIED','1')],['one'])}:{ok:false as const,error:{code:'STORAGE_ERROR' as const,message:'数据库不可读'}})
  const first=await loadQueue([a,b],'ALL',read,()=>false)
  expect(first.items.map(x=>x.task.id)).toEqual(['one'])
  expect(first.failures).toEqual([{projectId:'b',projectName:'项目b',message:'数据库不可读'}])
  const retry=await loadQueue([b],'ALL',async()=>({ok:true,value:detail(b,[task('b','two','BLOCKED','2','完整原因')])}),()=>false)
  expect(retry.failures).toEqual([]);expect(retry.items[0]?.task.block_reason).toBe('完整原因')
  expect(read).toHaveBeenCalledTimes(2)
 })
 it('并发读取有界，筛选变化取消后不继续读也不接受晚到结果',async()=>{
  const projects=Array.from({length:6},(_,i)=>project(String(i),{BLOCKED:1}))
  const resolvers:Array<(value:{ok:true;value:ProjectDetail})=>void>=[]
  const read=vi.fn(()=>new Promise<{ok:true;value:ProjectDetail}>(resolve=>resolvers.push(resolve)))
  let cancelled=false
  const loading=loadQueue(projects,'ALL',read,()=>cancelled)
  expect(read).toHaveBeenCalledTimes(4)
  cancelled=true
  resolvers.forEach((resolve,i)=>resolve({ok:true,value:detail(projects[i]!,[task(String(i),'late','BLOCKED','1')])}))
  expect((await loading).items).toEqual([]);expect(read).toHaveBeenCalledTimes(4)
 })
})
