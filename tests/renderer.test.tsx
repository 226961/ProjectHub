import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Overview } from '../src/renderer/projects/Overview'
import type { ProjectSummary } from '../src/shared/projects'
import {actionSummary,taskProgress} from './fixtures/task-progress'

describe('project overview', () => {
  it('shows an actionable empty state', () => {
    const html = renderToStaticMarkup(<Overview projects={[]} onOpen={() => {}} onCreate={() => {}} />)
    expect(html).toContain('还没有项目')
    expect(html).toContain('注册项目')
  })
  it('shows each project’s goal, mainline, nonzero status buckets and real pending count', () => {
    const p: ProjectSummary = { action_summary:actionSummary(),id: '1', name: '<script>example</script>', directory: null, goal: '项目实际目标', tech_stack: '', version: '', tags: [], priority: 1, status: 'ACTIVE', current_phase_id: 'p', focus_task_id: 't', revision: 1, created_at: '', updated_at: '', current_phase_name: '迭代阶段', focus_task_title: '当前任务', phase_count: 2, ...taskProgress({BLOCKED:1,VERIFIED:2,DEFERRED:1}), blocked_count: 1, in_progress_count: 0, new_requirement_count: 1, pending_acceptance_count: 1 }
    const direct: ProjectSummary = {...p,id:'2',name:'无阶段项目',current_phase_id:null,focus_task_id:null,current_phase_name:null,focus_task_title:null,phase_count:0,...taskProgress(),blocked_count:0,new_requirement_count:0,pending_acceptance_count:0}
    const html = renderToStaticMarkup(<Overview projects={[p,direct]} onOpen={() => {}} onCreate={() => {}} />)
    for(const text of ['项目实际目标','迭代阶段','当前任务','2 个阶段','总任务 4','常规推进 3','已延期 <strong>1','已验证 <strong>2','1 项待人工验收','1 项阻塞','1 项待处理需求','无阶段项目','0 个阶段','尚无任务']){
      expect(html).toContain(text)
    }
    expect(html).not.toContain('已取消 <strong>0')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
  })
  it('leaves acceptance/verification/blocked to the queue and expands the requirement card beyond three projects', () => {
    const calls:unknown[][]=[]
    const base={...taskProgress({IMPLEMENTED:2,VERIFIED:3}),action_summary:actionSummary(),directory:null,goal:'',tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE' as const,current_phase_id:null,focus_task_id:null,revision:1,created_at:'',updated_at:'',current_phase_name:null,focus_task_title:null,phase_count:0,blocked_count:0,in_progress_count:0,new_requirement_count:1,pending_acceptance_count:2}
    const projects=Array.from({length:4},(_,index)=>({...base,id:String(index),name:`需求项目 ${index}`}))
    const html=renderToStaticMarkup(<Overview projects={projects} onOpen={(...args)=>calls.push(args)} onCreate={()=>{}}/>)
    // 处置队列承担待验收/需补验证/阻塞的集中入口。
    expect(html).toContain('处置队列')
    // 「需要你关注」只保留队列未覆盖的「新想法待处理」，不再重复验收/验证计数。
    const start=html.indexOf('aria-label="需要你关注"')
    expect(start).toBeGreaterThan(-1)
    const attention=html.slice(start,html.indexOf('</section>',start))
    expect(attention).toContain('新想法待处理<b>4</b>')
    expect(attention).not.toContain('待人工验收<b>');expect(attention).not.toContain('需补验证<b>')
    // 默认收起：涉及 3 个及以上项目时不直接铺开项目名，只保留展开入口。
    expect(attention).not.toContain('需求项目 0');expect(attention).not.toContain('需求项目 3')
    expect(attention).toContain('4 个项目');expect(attention).toContain('展开全部 4 个项目')
    expect(calls).toEqual([])
  })
})
