import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {ContextDraft,ContextSnapshot} from '../src/shared/memory'
import {ContextContent,ContextConfirmation,ContextHistory,ContextSnapshotView} from '../src/renderer/memory/ContextPage'
import {ContextRetrieval} from '../src/renderer/memory/ContextRetrieval'
import {Shell} from '../src/renderer/ui/Shell'

const draft:ContextDraft={body:'# 项目恢复\n\n## 事实\n<原样正文>\n\n## 规则建议（待确认）\n核对当前任务',generated_at:'2026-11-12T01:00:00Z',source_refs:['project:p','memory:p:revision:2','session:s'],source_revision:3}
const snapshot:ContextSnapshot={...draft,id:'old-snapshot',project_id:'p',created_at:'2026-11-12T02:00:00Z'}
it('displays the backend Markdown literally with its source refs and generation time',()=>{
 const html=renderToStaticMarkup(<ContextContent content={draft}/>)
 expect(html).toContain('# 项目恢复');expect(html).toContain('## 事实');expect(html).toContain('规则建议（待确认）');expect(html).toContain('&lt;原样正文&gt;')
 for(const source of draft.source_refs)expect(html).toContain(source)
 expect(html).toMatch(/datetime="2026-11-12T01:00:00Z"/i);expect(html).not.toContain('<原样正文>')
})
it('requires explicit confirmation before saving a generated draft and keeps external actions on saved snapshots',()=>{
 const html=renderToStaticMarkup(<ContextConfirmation projectId="p" draft={draft} onCancel={()=>{}} onSaved={async()=>{}}/>)
 expect(html).toContain('type="checkbox"');expect(html).toContain('我已核对');expect(html).toMatch(/type="submit"[^>]*disabled=""/)
 expect(html).toContain('确认并保存上下文快照');expect(html).not.toContain('导出 Markdown');expect(html).not.toContain('已保存')
})
it('history reads the selected immutable original rather than regenerating current project data',()=>{
 const html=renderToStaticMarkup(<ContextHistory snapshots={[snapshot]} selectedId={snapshot.id} onOpen={()=>{}}/>)
 expect(html).toContain('查看原文');expect(html).toContain('old-snap');expect(html).toContain('快照历史')
 const original=renderToStaticMarkup(<ContextSnapshotView snapshot={snapshot}/>)
 expect(original).toContain('&lt;原样正文&gt;');expect(original).toContain('project:p');expect(original).toContain('复制 Markdown');expect(original).toContain('导出 Markdown')
 expect(original).not.toContain('正在保存');expect(original).not.toContain('已复制');expect(original).not.toContain('已导出')
})
it('empty context history makes no success claim and sources missing in a draft remain explicit',()=>{
 expect(renderToStaticMarkup(<ContextHistory snapshots={[]} selectedId={null} onOpen={()=>{}}/>)).toContain('暂无已保存的上下文快照')
 expect(renderToStaticMarkup(<ContextContent content={{...draft,source_refs:[]}}/>)).toContain('未记录来源')
})
it('explains that remote consent covers query and candidate text, without disabling local embeddings',()=>{
 const html=renderToStaticMarkup(<ContextRetrieval projectId="p"/>)
 expect(html).toContain('不勾选时不外发，仍可使用已配置的本地向量')
 expect(html).toContain('将查询和候选文本发送到远程 Embeddings 服务')
})
it('labels the shell as a local desktop app without a stale release stage',()=>{
 const html=renderToStaticMarkup(<Shell active="memory" projectName="项目" projects={[]} busy={false} breadcrumb="记忆与恢复" onNavigate={()=>{}} onProject={()=>{}}>恢复内容</Shell>)
 expect(html).toContain('Windows 桌面版');expect(html).not.toContain('V0.4');expect(html).not.toContain('A1 基础检查');expect(html).not.toContain('正式交付')
})
