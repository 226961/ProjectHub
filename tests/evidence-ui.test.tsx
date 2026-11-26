import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {FlowHistory} from '../src/renderer/lifecycle/FlowPanel'
import type {FlowDetail,Verification} from '../src/shared/lifecycle'

const verification=(id:string,extra:Partial<Verification>={}):Verification=>({id,execution_id:'old',method:'TEST',scope:'旧执行完整范围',command:'npm test',state:'旧状态',passed:1,covers_scope:1,notes:'可读验证说明',references:'  C:\\证据\\报告.txt\r\nhttps://example.test/a?x=1&y=2\n<script>原文</script>  ',created_at:'2026-11-11T00:00:00Z',resolved_by:null,...extra})
function fixture():FlowDetail{return {
 task:{id:'t',project_id:'p',status:'IMPLEMENTED',work_epoch:2,current_execution_id:'new'} as FlowDetail['task'],snapshots:[],
 executions:['new','old'].map(id=>({id,project_id:'p',task_id:'t',actor:'人工',outcome:'SUCCESS',summary:id,state:id==='old'?'旧状态':'新状态',snapshot_id:null,work_epoch:id==='old'?1:2,created_at:'2026-11-11T00:00:00Z'})),
 verifications:[verification('fix'),verification('fail',{passed:0,scope:'原始失败范围',notes:'原始失败原因',resolved_by:'fix'}),verification('new-proof',{execution_id:'new',scope:'新执行范围'})],
 acceptances:[{id:'a',execution_id:'old',passed:1,notes:'历史人工验收结论',verification_ids:'["fix"]',created_at:'2026-11-11T00:00:00Z'}]
}}
const render=(flow=fixture())=>renderToStaticMarkup(<FlowHistory flow={flow} history={[]} targetExecutionId="old"/>)

it('separates current and old rounds and shows readable acceptance and both resolution directions',()=>{
 const html=render()
 expect(html).toContain('当前任务状态：已实现')
 expect(html).toContain('旧轮次');expect(html).toContain('当前轮次');expect(html).toContain('当前目标执行')
 expect(html).toContain('人工验收通过');expect(html).toContain('历史人工验收结论')
 expect(html).toMatch(/依据验证[\s\S]*href="#verification-fix"[^>]*>[^<]*旧执行完整范围/)
 expect(html).toMatch(/解决此失败[\s\S]*href="#verification-fix"/)
 expect(html).toMatch(/已解决的失败[\s\S]*href="#verification-fail"/)
 expect(html).toContain('测试');expect(html).not.toContain('[&quot;fix&quot;]')
})
it('keeps legacy reference text escaped and unaltered, with explicit empty references',()=>{
 const flow=fixture();flow.verifications.push(verification('empty',{references:''}))
 const html=render(flow)
 expect(html).toContain('  C:\\证据\\报告.txt\r\nhttps://example.test/a?x=1&amp;y=2\n&lt;script&gt;原文&lt;/script&gt;  ')
 expect(html).not.toContain('href="https://');expect(html).not.toContain('<script>')
 expect(html).toContain('复制已保存引用');expect(html).toContain('无外部引用')
})
it('does not borrow acceptance or resolution evidence from another execution',()=>{
 const flow=fixture();flow.acceptances[0]!.verification_ids='["new-proof","missing"]';flow.verifications[1]!.resolved_by='new-proof'
 const html=render(flow)
 expect(html).toContain('依据记录不存在或不属于本执行')
 expect(html).toContain('解决记录不存在或不是本执行的通过验证')
 expect(html).not.toContain('href="#verification-new-proof"')
})
it.each(['broken','{}','[42]','[]'])('degrades unreadable or empty acceptance references without crashing: %s',value=>{
 const flow=fixture();flow.acceptances[0]!.verification_ids=value
 const html=render(flow)
 expect(html).toContain(value==='[]'?'未记录关联验证':'验收依据格式异常')
 expect(html).toContain('历史人工验收结论')
})
it('excludes executions belonging to another task even without a navigation target',()=>{
 const flow=fixture();flow.executions.push({...flow.executions[0]!,id:'foreign',task_id:'other',summary:'不应展示的执行'})
 expect(renderToStaticMarkup(<FlowHistory flow={flow} history={[]}/>)).not.toContain('不应展示的执行')
})
