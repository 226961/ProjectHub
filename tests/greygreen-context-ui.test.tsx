import {expect,it,vi} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {ContextDraft,SessionIndex} from '../src/shared/memory'
import {ContextContent,ContextResume,ContextPage,ContextSaveFeedback} from '../src/renderer/memory/ContextPage'

const draft:ContextDraft={body:'# 后端原文\n\n## 事实\n不得裁剪',generated_at:'2026-11-12T01:00:00Z',source_refs:['memory:p:revision:2','session:s'],source_revision:3}
const session:SessionIndex={id:'s',project_id:'p',title:'会话停在冲突复核',agent:'Agent A',summary:'完成冲突留底，等待人工核对。',reference:'原始引用正文',task_id:null,snapshot_id:null,revision:2,created_at:'2026-11-11T01:00:00Z',updated_at:'2026-11-12T02:00:00Z'}

it('并排展示停点主线与后端原文，并保持来源与正文完整',()=>{
 const html=renderToStaticMarkup(<><ContextResume projectId="p" overview={{phaseName:'增量整理',nextStep:'核对冲突留底',focusTitle:'冲突检测与只读留底'}} sessions={[session]} sessionLoading={false} sessionError="" onRetry={()=>{}}/><ContextContent content={draft}/></>)
 expect(html).toContain('上次停点／当前主线与下一步')
 expect(html).toContain('核对冲突留底')
 expect(html).toContain('冲突检测与只读留底')
 expect(html).toContain('# 后端原文')
 expect(html).toContain('memory:p:revision:2')
 expect(html).toContain('后端原文草稿')
})

it('缺少会话索引时明确说明而不阻断后端草稿',()=>{
 const html=renderToStaticMarkup(<><ContextResume projectId="p" overview={{nextStep:'下一步建议'}} sessions={[]} sessionLoading={false} sessionError="" onRetry={vi.fn()}/><ContextContent content={draft}/></>)
 expect(html).toContain('没有可用的会话索引')
 expect(html).toContain('下一步建议')
 expect(html).toContain('# 后端原文')
})

it('保存成功反馈位于内容流且保留可操作成功文案',()=>{
 const html=renderToStaticMarkup(<ContextSaveFeedback message="上下文快照已保存，正文与来源保持不变。"/>)
 expect(html).toContain('role="status"')
 expect(html).toMatch(/class="[^"]*notice[^"]*"/)
 expect(html).toContain('上下文快照已保存，正文与来源保持不变。')
 expect(html).not.toContain('toast')
})

it('保留原 ContextPage 用法并提供可选主线接口',()=>{
 const html=renderToStaticMarkup(<ContextPage projectId="p" overview={{phaseName:'阶段一',nextStep:'下一步'}}/>)
 expect(html).toContain('上下文恢复')
})
