import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {Shell} from '../src/renderer/ui/Shell'
import {ProjectView} from '../src/renderer/projects/ProjectView'
import {useSetViewState,ViewStateProvider} from '../src/renderer/ui/ViewState'
import type {ProjectDetail} from '../src/shared/projects'
import {actionSummary,taskProgress} from './fixtures/task-progress'
const detail:ProjectDetail={action_summary:actionSummary(),project:{id:'p',name:'真实项目',goal:'保持主线',directory:null,tech_stack:'React',version:'1',tags:[],priority:1,status:'ACTIVE',current_phase_id:'phase',focus_task_id:'task',revision:1,created_at:'',updated_at:''},phases:[{id:'phase',project_id:'p',name:'当前阶段',goal:'阶段目标',position:0,revision:1,created_at:'',updated_at:''}],tasks:[{id:'task',project_id:'p',phase_id:'phase',title:'关注任务',description:'描述',scope:'范围',non_goals:'禁止范围',acceptance:'验收条件',priority:1,status:'PLANNED',block_reason:'',resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at:''}],requirements:[],history:[],progress:taskProgress({PLANNED:1}),phase_progress:{phase:taskProgress({PLANNED:1})},unassigned_progress:taskProgress(),pending_acceptance_task_ids:[]}
it('keeps global and project navigation entries in their own rails',()=>{
 const html=renderToStaticMarkup(<Shell active="workspace" projectName="真实项目" projects={[]} busy={false} breadcrumb="项目概览" onNavigate={()=>{}} onProject={()=>{}}><p>内容</p></Shell>)
 const globalNav=html.match(/<nav(?=[^>]*aria-label="主导航")[^>]*>(.*?)<\/nav>/)?.[1]??''
 const projectNav=html.match(/<nav(?=[^>]*aria-label="项目导航")[^>]*>(.*?)<\/nav>/)?.[1]??''
 expect(globalNav).toContain('项目总览');expect(globalNav).toContain('备份与恢复')
 expect(globalNav).not.toContain('需求池');expect(globalNav).not.toContain('交接卡')
 expect(projectNav).toContain('需求池');expect(projectNav).toContain('交接卡')
 expect(projectNav).not.toContain('项目总览');expect(projectNav).not.toContain('备份与恢复')
 const overview=renderToStaticMarkup(<Shell active="overview" projectName={null} projects={[]} busy={false} breadcrumb="项目总览" onNavigate={()=>{}} onProject={()=>{}}><p>内容</p></Shell>)
 expect(overview).not.toContain('aria-label="项目导航"')
})
it('project overview contains focus and summaries, not full tasks, requirements, Git or history',()=>{
 const html=renderToStaticMarkup(<ProjectView detail={detail} onEdit={()=>{}} onRefresh={()=>{}} />)
 expect(html).toContain('关注任务');expect(html).toContain('aria-label="项目导航"');expect(html).toContain('资料与 Git')
 for(const label of ['项目任务','需求池','操作历史'])expect(html).not.toContain('aria-label="'+label+'"')
 expect(html).not.toContain('新增阶段');expect(html).not.toContain('编辑任务')
})
function TaskListFixture({detail:input}:{detail:ProjectDetail}){
 const setViewState=useSetViewState()
 setViewState(input.project.id+'.taskMode','list')
 return <ProjectView section="tasks" detail={input} onEdit={()=>{}} onRefresh={()=>{}} />
}
function TaskBoardFixture({detail:input}:{detail:ProjectDetail}){
 const setViewState=useSetViewState()
 setViewState(input.project.id+'.taskMode','board')
 return <ProjectView section="tasks" detail={input} onEdit={()=>{}} onRefresh={()=>{}} />
}
it('shows the workbench by default, the stage board on demand, and preserves order and whole-group counts in the folded list',()=>{
 // 默认是工作台：左阶段列表 + 右当前阶段任务。
 const workbenchHtml=renderToStaticMarkup(<ViewStateProvider><ProjectView section="tasks" detail={detail} onEdit={()=>{}} onRefresh={()=>{}} /></ViewStateProvider>)
 expect(workbenchHtml).toContain('任务工作台');expect(workbenchHtml).toContain('aria-label="阶段列表"');expect(workbenchHtml).toContain('开始任务')
 // 阶段板保留为可切换的全部任务视图。
 const boardHtml=renderToStaticMarkup(<ViewStateProvider><TaskBoardFixture detail={detail}/></ViewStateProvider>)
 expect(boardHtml).toContain('阶段板');expect(boardHtml).toContain('role="region" aria-label="阶段板滚动区" aria-describedby="stage-board-guide"')
 const source=detail.tasks[0]!
 const phases=[{...detail.phases[0]!,id:'earlier',name:'已规划阶段',position:0,goal:'阶段目标的完整说明'},{...detail.phases[0]!,position:1}]
 const tasks=[source,{...source,id:'blocked',phase_id:'earlier',title:'先解决的阻塞',status:'BLOCKED' as const},{...source,id:'direct',phase_id:null,title:'未排期任务'}]
 const input={...detail,phases,tasks,progress:taskProgress({PLANNED:2,BLOCKED:1}),phase_progress:{earlier:taskProgress({BLOCKED:1}),phase:taskProgress({PLANNED:1})},unassigned_progress:taskProgress({PLANNED:1})}
 const html=renderToStaticMarkup(<ViewStateProvider><TaskListFixture detail={input}/></ViewStateProvider>)
 expect(html).toContain('筛选任务阶段');expect(html).toContain('全部阶段');expect(html).toContain('未分配阶段')
 const groups=[...html.matchAll(/<details[^>]*data-phase-id="([^"]+)"[^>]*>/g)]
 expect(groups.map(group=>group[1])).toEqual(['earlier','phase','NONE'])
 expect(groups.map(group=>group[0].includes('open=""'))).toEqual([false,true,false])
 expect(html).toContain('阻塞 1');expect(html).toContain('阶段目标的完整说明');expect(html).toContain('已验收 0 / 常规推进 1')
 expect(html).toContain('查看任务详情');expect(html).toContain('开始任务');expect(html).not.toContain('允许范围')
})

it('shows the unassigned task group on the stage board when a project uses no phases',()=>{
 const input={...detail,project:{...detail.project,current_phase_id:null,focus_task_id:null},phases:[],tasks:[{...detail.tasks[0]!,phase_id:null}],phase_progress:{},unassigned_progress:taskProgress({PLANNED:1})}
 const html=renderToStaticMarkup(<ViewStateProvider><ProjectView section="tasks" detail={input} onEdit={()=>{}} onRefresh={()=>{}} /></ViewStateProvider>)
 expect(html).toContain('直接管理的任务');expect(html).toContain('data-phase-id="NONE"');expect(html).toContain('id="task-task"')
 const listHtml=renderToStaticMarkup(<ViewStateProvider><TaskListFixture detail={input}/></ViewStateProvider>)
 expect(listHtml).toMatch(/<details[^>]*data-phase-id="NONE"[^>]*open=""/)
 expect(listHtml).toContain('id="task-task"')
})

import {ResultForm} from '../src/renderer/lifecycle/ResultForm'
import type {FlowDetail} from '../src/shared/lifecycle'
const flow:FlowDetail={task:detail.tasks[0]!,snapshots:[],executions:[],verifications:[],acceptances:[]}
it('result form starts with execution only and exposes an explicit registration purpose',()=>{
 const html=renderToStaticMarkup(<ResultForm flow={flow} onClose={()=>{}} onSaved={async()=>{}} />)
 expect(html).toContain('登记目的');expect(html).toContain('执行者');expect(html).toContain('读取当前 Git 提交');expect(html).not.toContain('本次登记实际验证');expect(html).not.toContain('本人现在作出人工验收决定')
})
it('accepted task result form exposes a direct shortcut to adjust task status when reopening is required',()=>{
 const acceptedFlow:FlowDetail={...flow,task:{...detail.tasks[0]!,status:'ACCEPTED'}}
 const html=renderToStaticMarkup(<ResultForm flow={acceptedFlow} initialPurpose="acceptance" onClose={()=>{}} onChangeStatus={()=>{}} onSaved={async()=>{}} />)
 expect(html).toContain('人工验收决定（必选）')
})
it('verification-only entry does not manufacture a new execution when there is no valid target',()=>{
 const html=renderToStaticMarkup(<ResultForm flow={flow} initialPurpose="verification" onClose={()=>{}} onSaved={async()=>{}} />)
 expect(html).toContain('暂无当前轮次的有效成功执行');expect(html).not.toContain('执行者或工具（必填）');expect(html).toContain('验证范围（必填）')
})
it('acceptance-only entry excludes execution and verification fields; combined mode remains available',()=>{
 const html=renderToStaticMarkup(<ResultForm flow={flow} initialPurpose="acceptance" onClose={()=>{}} onSaved={async()=>{}} />)
 expect(html).toContain('人工验收决定（必选）');expect(html).not.toContain('验证范围（必填）');expect(html).not.toContain('执行者或工具（必填）')
 const combined=renderToStaticMarkup(<ResultForm flow={flow} initialPurpose="combined" onClose={()=>{}} onSaved={async()=>{}} />)
 expect(combined).toContain('本次登记实际验证');expect(combined).toContain('本人现在作出人工验收决定')
})

it('Git resources show refresh timing and keep manual refresh without adding global polling UI',()=>{
 const html=renderToStaticMarkup(<ProjectView section="resources" detail={detail} onEdit={()=>{}} onRefresh={()=>{}} />)
 expect(html).toContain('每 10 秒自动刷新')
 expect(html).toContain('切到后台或离开本页后暂停')
 expect(html).toContain('刷新 Git 只读状态')
 expect(html).toContain('暂无结果，不视为干净工作区')
 const overview=renderToStaticMarkup(<ProjectView section="workspace" detail={detail} onEdit={()=>{}} onRefresh={()=>{}} />)
 expect(overview).not.toContain('每 10 秒自动刷新')
})

import {ProjectEditor} from '../src/renderer/projects/Editors'
it('task status guidance points to the current result entry and does not offer evidence-free completion',()=>{
 const html=renderToStaticMarkup(<ProjectEditor editor={{kind:'task-status',item:detail.tasks[0]!}} detail={detail} onCancel={()=>{}} onSaved={async()=>{}} />)
 expect(html).toContain('查看任务详情 → 执行与验收')
 expect(html).toContain('已实现 → 已验证 → 已验收')
 expect(html).toContain('不提供独立的“已完成”选项')
 expect(html).not.toContain('交接与结果')
 for(const value of ['DONE','COMPLETED','IMPLEMENTED','VERIFIED','ACCEPTED'])expect(html).not.toContain(`<option value="${value}"`)
})
