import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {ActionIssues,BlockReason,NextStepSummary} from '../src/renderer/projects/ActionSummary'
import {actionSummary} from './fixtures/task-progress'

it('shows missing next step separately from real memory time and focus guidance',()=>{
 const absent=renderToStaticMarkup(<NextStepSummary memory={null}/>)
 expect(absent).toContain('尚未记录下一步行动');expect(absent).not.toContain('项目记忆更新于')
 const present=renderToStaticMarkup(<NextStepSummary memory={{next_step:'等待人工验收\n'+ '<长内容>'.repeat(50),updated_at:'2026-11-21T01:00:00Z'}}/>)
 expect(present).toContain('等待人工验收');expect(present).toContain('项目记忆更新于');expect(present).toContain('展开完整下一步')
 expect(present).toContain('独立，请核对');expect(present).not.toContain('已过期');expect(present).not.toContain('<长内容>')
})

it('shows original task and issue references and explicit all-items entries',()=>{
 const summary={...actionSummary(),blocked_tasks:[{id:'task',title:'阻塞任务',reason:'缺少设备',truncated:false}],open_issue_count:4,open_issues:[{id:'issue',title:'问题标题',details:'原问题详情',truncated:true}]}
 const html=renderToStaticMarkup(<ActionIssues summary={summary} blockedCount={4} onTarget={()=>{}} onAllBlocked={()=>{}} onAllIssues={()=>{}}/>)
 for(const text of ['缺少设备','原问题详情','查看原任务','查看原问题','查看全部阻塞任务（4）','查看全部问题（4 项未解决）'])expect(html).toContain(text)
 expect(renderToStaticMarkup(<BlockReason reason=""/>)).toContain('未记录阻塞原因')
})
