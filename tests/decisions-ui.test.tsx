import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {DecisionList,DecisionHistory,DecisionForm} from '../src/renderer/projects/Decisions'
import type {Decision,DecisionDetail} from '../src/shared/decisions'
import type {ProjectDetail} from '../src/shared/projects'
const decision:Decision={id:'d',project_id:'p',task_id:null,title:'<本地优先>',conclusion:'使用 SQLite',rationale:'轻量',alternatives:'无服务端',impact:'易备份',revision:2,created_at:'2026-11-08T00:00:00.000Z',updated_at:'2026-11-08T01:00:00.000Z'}
it('shows a project decision entry with no hard-delete or fake AI features',()=>{
 const html=renderToStaticMarkup(<DecisionList decisions={[]} tasks={[]} onEdit={()=>{}} onHistory={()=>{}} />)
 expect(html).toContain('新增技术决策');expect(html).toContain('暂无技术决策');expect(html).not.toContain('删除');expect(html).not.toContain('AI 自动')
})
it('renders current decisions escaped, with edit and complete history actions',()=>{
 const html=renderToStaticMarkup(<DecisionList decisions={[decision]} tasks={[]} onEdit={()=>{}} onHistory={()=>{}} />)
 expect(html).toContain('&lt;本地优先&gt;');expect(html).toContain('使用 SQLite');expect(html).toContain('查看修订历史');expect(html).toContain('修订决策');expect(html).toContain('第 2 版')
})
it('displays old version content and its historical task association independently from current data',()=>{
 const detail:DecisionDetail={decision,revisions:[{...decision,decision_id:'d'},{...decision,decision_id:'d',revision:1,conclusion:'旧结论',task_id:'t'}]}
 const html=renderToStaticMarkup(<DecisionHistory detail={detail} tasks={[]} />)
 expect(html).toContain('第 1 版');expect(html).toContain('旧结论');expect(html).toContain('t');expect(html).toContain('备选方案');expect(html).toContain('影响')
})
it('uses required fields and project-owned task selection for edits, retaining optional content',()=>{
 const detail={project:{id:'p',name:'当前项目'},tasks:[{id:'t',title:'本项目任务'}]} as unknown as ProjectDetail
 const html=renderToStaticMarkup(<DecisionForm detail={detail} item={decision} onCancel={()=>{}} onSaved={async()=>{}} />)
 for(const label of ['决策标题（必填）','决策结论（必填）','决策理由（必填）','关联任务（可选）','备选方案（可选）','影响（可选）'])expect(html).toContain(label)
 expect(html).toContain('本项目任务');expect(html).toContain('修订会保留');expect(html).not.toContain('删除')
})
