import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {HistoryResults} from '../src/renderer/history/HistoryPage'
import {FlowHistory} from '../src/renderer/lifecycle/FlowPanel'
import {Shell} from '../src/renderer/ui/Shell'
import type {FlowDetail} from '../src/shared/lifecycle'
import type {HistoryItem} from '../src/shared/history'
const record:HistoryItem={id:'old',project_id:'p',task_id:'t',work_epoch:1,actor:'人工',outcome:'FAILED',summary:'<旧摘要>',state:'v1',snapshot_id:'snapshot-old',created_at:'2026-11-11T00:00:00.000Z',project_name:'项目',task_title:'任务',task_status:'VERIFIED',current_work_epoch:2,current_execution_id:'new'}
const flow:FlowDetail={task:{id:'t',project_id:'p',status:'VERIFIED',current_execution_id:'new',work_epoch:2} as FlowDetail['task'],executions:[{...record,id:'new',outcome:'SUCCESS',snapshot_id:'snapshot-new',work_epoch:2},record],snapshots:[{id:'snapshot-new',project_id:'p',task_id:'t',template_version:'1',body:'最新快照',created_at:''},{id:'snapshot-old',project_id:'p',task_id:'t',template_version:'1',body:'指定旧快照',created_at:''}],verifications:[],acceptances:[]}
it('adds a genuine global entry independent of a selected project',()=>{
 const html=renderToStaticMarkup(<Shell active="history" projectName={null} projects={[]} busy={false} breadcrumb="执行历史" onNavigate={()=>{}} onProject={()=>{}}>内容</Shell>)
 expect(html).toContain('aria-label="执行历史"');expect(html).toContain('aria-current="page"')
})
it('renders loading, errors with retry, empty results and escaped history rows',()=>{
 const render=(state:Parameters<typeof HistoryResults>[0]['state'])=>renderToStaticMarkup(<HistoryResults state={state} tab="executions" onRetry={()=>{}} onOpen={()=>{}}/>)
 expect(render({loading:true,data:null,error:''})).toContain('正在查询')
 const error=render({loading:false,data:null,error:'读取失败'});expect(error).toContain('role="alert"');expect(error).toContain('重试查询')
 expect(render({loading:false,data:{items:[],total:0,page:1,page_size:50},error:''})).toContain('没有符合条件')
 const html=render({loading:false,data:{items:[record],total:1,page:1,page_size:50},error:''})
 expect(html).toContain('&lt;旧摘要&gt;');expect(html).toContain('失败');expect(html).toContain('查看执行详情');expect(html).toContain('旧轮次')
 expect(html).toContain('data-execution-id="old" data-history-anchor="execution-old"')
})
it('keeps pending-acceptance result labels and counts separate from execution history',()=>{
 const html=renderToStaticMarkup(<HistoryResults state={{loading:false,error:'',data:{items:[record],total:3,page:1,page_size:25}}} tab="pending" onRetry={()=>{}} onOpen={()=>{}}/>)
 expect(html).toContain('aria-label="待验收查询结果"')
 expect(html).toContain('<p role="status">共 3 项待验收任务</p>')
 expect(html).not.toContain('条执行记录')
})
it('opens only the exact target execution and its linked old snapshot',()=>{
 const html=renderToStaticMarkup(<FlowHistory flow={flow} history={[]} targetExecutionId="old"/>)
 expect(html).toMatch(/id="execution-old"[^>]*open=""/);expect(html).not.toMatch(/id="execution-new"[^>]*open=""/)
 expect(html).toContain('指定旧快照');expect(html).not.toContain('保存结果');expect(html).not.toContain('生成最新交接草稿')
})
it('does not fall back to the latest execution or snapshot when a target is absent',()=>{
 const missing=renderToStaticMarkup(<FlowHistory flow={flow} history={[]} targetExecutionId="absent"/>);expect(missing).toContain('目标执行不存在');expect(missing).not.toContain('最新快照')
 const noSnapshot={...flow,executions:[{...record,snapshot_id:null}]}
 expect(renderToStaticMarkup(<FlowHistory flow={noSnapshot} history={[]} targetExecutionId="old"/>)).toContain('未关联交接快照')
 const foreign={...flow,executions:[{...record,task_id:'another'}]}
 expect(renderToStaticMarkup(<FlowHistory flow={foreign} history={[]} targetExecutionId="old"/>)).toContain('目标执行不存在')
})
