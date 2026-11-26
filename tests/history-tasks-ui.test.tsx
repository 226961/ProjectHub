import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import * as historyPage from '../src/renderer/history/HistoryPage'
import * as app from '../src/renderer/App'
import {FlowPanel,FlowHistory} from '../src/renderer/lifecycle/FlowPanel'
import type {TaskSearchItem,HistoryItem} from '../src/shared/history'
import type {FlowDetail} from '../src/shared/lifecycle'

const task:TaskSearchItem={id:'task',project_id:'project',phase_id:null,title:'<历史任务>',description:'没有执行的说明',scope:'',non_goals:'',acceptance:'',priority:1,status:'CANCELLED',block_reason:'',resume_status:null,revision:1,created_at:'2026-11-11T00:00:00.000Z',updated_at:'2026-11-11T00:00:00.000Z',work_epoch:1,current_execution_id:null,project_name:'归档项目',phase_name:null}
const execution:HistoryItem={id:'old-execution',project_id:task.project_id,task_id:task.id,work_epoch:1,actor:'人工',outcome:'FAILED',summary:'旧失败',state:'v1',snapshot_id:null,created_at:task.created_at,project_name:task.project_name,task_title:task.title,task_status:task.status,current_work_epoch:2,current_execution_id:'current-execution'}
it('shows cancelled tasks without executions, readable phase and escaped descriptions',()=>{
 expect(historyPage.HistoryTaskResults).toBeTypeOf('function')
 const html=renderToStaticMarkup(<historyPage.HistoryTaskResults state={{loading:false,error:'',data:{items:[task,{...task,id:'accepted',status:'ACCEPTED',phase_name:'旧阶段'}],total:2,page:1,page_size:50}}} onRetry={()=>{}} onOpen={()=>{}}/>)
 expect(html).toContain('&lt;历史任务&gt;');expect(html).toContain('没有执行的说明');expect(html).toContain('已取消');expect(html).toContain('已验收');expect(html).toContain('未关联阶段');expect(html).toContain('旧阶段');expect(html).toContain('查看完整执行链');expect(html).not.toContain('查看执行详情')
 expect(html).toContain('data-task-id="task" data-history-anchor="task-task"')
 expect(html).toContain('<p role="status">共 2 项任务</p>')
})
it('offers loading, empty and retry states for task search',()=>{
 expect(historyPage.HistoryTaskResults).toBeTypeOf('function')
 const render=(state:Parameters<typeof historyPage.HistoryTaskResults>[0]['state'])=>renderToStaticMarkup(<historyPage.HistoryTaskResults state={state} onRetry={()=>{}} onOpen={()=>{}}/>)
 expect(render({loading:true,data:null,error:''})).toContain('正在查询本地任务')
 expect(render({loading:false,data:null,error:'检索失败'})).toContain('重试查询')
 expect(render({loading:false,data:{items:[],total:0,page:2,page_size:25},error:''})).toContain('没有符合条件')
})
it('opens task history without an execution target and preserves exact execution navigation',()=>{
 expect(app.HistoryDetail).toBeTypeOf('function')
 const onClose=()=>{}
 const taskDetail=app.HistoryDetail({item:task,onClose})
 expect(taskDetail.type).toBe(FlowPanel)
 expect(taskDetail.props).toMatchObject({projectId:'project',taskId:'task',initialSection:'history',readOnly:true,onClose})
 expect(taskDetail.props).not.toHaveProperty('targetExecutionId')
 const executionDetail=app.HistoryDetail({item:execution,onClose})
 expect(executionDetail.props).toMatchObject({projectId:'project',taskId:'task',targetExecutionId:'old-execution',readOnly:true})
})
it('renders the complete execution chain and handles tasks with no execution',()=>{
 const flow:FlowDetail={task,executions:[execution,{...execution,id:'current-execution',work_epoch:2,outcome:'SUCCESS',summary:'新成功'}],snapshots:[],verifications:[],acceptances:[]}
 const html=renderToStaticMarkup(<FlowHistory flow={flow} history={[]}/>)
 expect(html).toContain('旧失败');expect(html).toContain('新成功');expect(html).not.toContain('目标执行不存在')
 expect(renderToStaticMarkup(<FlowHistory flow={{...flow,executions:[]}} history={[]}/>)).toContain('尚无执行记录')
})
it('routes memory (merged with recovery) and other views to their project sections',()=>{
 expect(app.projectSection).toBeTypeOf('function')
 expect(app.projectSection('memory')).toBe('memory')
 expect(app.projectSection('handoff')).toBe('handoff')
 expect(app.projectSection('resources')).toBe('resources')
})
