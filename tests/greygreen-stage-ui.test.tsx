import {expect,it,vi} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {ComponentProps} from 'react'
import type {PhaseTaskGroup} from '../src/renderer/projects/PhaseTaskGroup'
import {StageBoard} from '../src/renderer/projects/StageBoard'
import type {Requirement} from '../src/shared/requirements'
import type {Phase,Task} from '../src/shared/projects'
import {taskProgress} from './fixtures/task-progress'

type Group=ComponentProps<typeof PhaseTaskGroup>
const phase:Phase={id:'phase-a',project_id:'project',name:'准备阶段',goal:'核对准备事项',position:0,revision:1,created_at:'',updated_at:''}
const makeTask=(id:string,overrides:Partial<Task>={}):Task=>({id,project_id:'project',phase_id:phase.id,title:`任务 ${id}`,description:'任务说明',scope:'任务范围',non_goals:'',acceptance:'验收条件',priority:1,status:'PLANNED',block_reason:'',resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at:'',...overrides})
const requirements:Requirement[]=[{id:'req-1',project_id:'project',title:'来源需求标题',description:'',category:'',priority:1,status:'CONVERTED',converted_task_id:'focus',revision:1,created_at:'',updated_at:''}]
const group=(overrides:Partial<Group>={}):Group=>({id:phase.id,name:phase.name,phase,order:1,current:true,open:true,progress:taskProgress({PLANNED:3,VERIFIED:2,DEFERRED:1,CANCELLED:1}),shown:[makeTask('focus',{status:'PLANNED'}),makeTask('planned-two',{status:'PLANNED'}),makeTask('verified-not-ready',{status:'VERIFIED'}),makeTask('verified-ready',{status:'VERIFIED'}),makeTask('deferred',{status:'DEFERRED'}),makeTask('cancelled',{status:'CANCELLED'})],focusTaskId:'focus',readyTaskIds:new Set(['verified-ready']),requirements,onOpenChange:vi.fn(),onEdit:vi.fn(),onRequirement:vi.fn(),...overrides})

it('renders the phase board in supplied order with honest status and task actions',()=>{
 const first=group()
 const direct=group({id:'NONE',name:'未分配阶段',phase:undefined,order:undefined,current:false,progress:taskProgress({BLOCKED:1,CANCELLED:1}),shown:[makeTask('stale',{phase_id:'deleted-phase',status:'BLOCKED',block_reason:'等待重新安排'}),makeTask('unassigned',{phase_id:null,status:'CANCELLED'})]})
 const html=renderToStaticMarkup(<StageBoard mode="board" groups={[first,direct]} selectedTaskId="focus" onModeChange={()=>{}}/>)
 expect([...html.matchAll(/data-phase-id="([^"]+)"/g)].map(match=>match[1])).toEqual(['phase-a','NONE'])
 expect(html).toContain('data-phase-id="phase-a"')
 expect(html).toContain('id="task-focus"')
 expect(html).toContain('aria-current="true"')
 expect(html).toContain('关注中')
 expect(html).toContain('已验收 0 / 常规推进 5')
 expect(html).toContain('延期 1')
 expect(html).toContain('已取消')
 expect(html).toContain('显示 6 / 7 项')
 const notReadyTask=html.slice(html.indexOf('id="task-verified-not-ready"'),html.indexOf('</article>',html.indexOf('id="task-verified-not-ready"')))
 const readyTask=html.slice(html.indexOf('id="task-verified-ready"'),html.indexOf('</article>',html.indexOf('id="task-verified-ready"')))
 expect(notReadyTask).toContain('补充验证')
 expect(notReadyTask).not.toContain('人工验收')
 expect(readyTask).toContain('人工验收')
 expect(html).toContain('阶段关联失效')
 expect(html).toContain('等待重新安排')
 expect(html).toContain('调整任务状态')
 expect(html).toContain('编辑任务')
 expect(html).toContain('查看任务详情')
 expect(html).toContain('来源需求：')
 expect(html).toContain('编辑阶段')
})

it('reuses the collapsible phase groups for list mode and keeps empty/filter messaging',()=>{
 const phaseGroup=group({shown:[]})
 const direct=group({id:'NONE',name:'未分配阶段',phase:undefined,order:undefined,current:false,open:true,progress:taskProgress(),shown:[]})
 const html=renderToStaticMarkup(<StageBoard mode="list" groups={[phaseGroup,direct]} onModeChange={()=>{}}/>)
 expect([...html.matchAll(/data-phase-id="([^"]+)"/g)].map(match=>match[1])).toEqual(['phase-a','NONE'])
 expect(html).toContain('没有符合筛选条件的任务。')
 expect(html).toContain('这一组还没有任务。')
 expect(html).toContain('显示 0 / 7 项')
 expect(html).toContain('折叠清单')
})
