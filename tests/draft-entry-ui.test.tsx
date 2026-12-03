import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {ProjectDetail} from '../src/shared/projects'
import {ProjectEditor} from '../src/renderer/projects/Editors'
import {ContextConfirmation} from '../src/renderer/memory/ContextPage'
import type {RetrievedContextItem} from '../src/shared/memory'
import {FormDraftProvider} from '../src/renderer/ui/FormDraft'
import {actionSummary,taskProgress} from './fixtures/task-progress'

const project:ProjectDetail['project']={id:'p',name:'项目',directory:null,goal:'',tech_stack:'',version:'',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:1,created_at:'',updated_at:''}
const detail:ProjectDetail={project,phases:[],tasks:[],requirements:[],history:[],action_summary:actionSummary(),progress:taskProgress(),phase_progress:{},unassigned_progress:taskProgress(),pending_acceptance_task_ids:[]}

it('项目状态使用现有表单与草稿环境',()=>{
 const html=renderToStaticMarkup(<FormDraftProvider databasePath="D:/Test/db.sqlite"><ProjectEditor editor={{kind:'project-status'}} detail={detail} onCancel={()=>{}} onSaved={async()=>{}}/></FormDraftProvider>)
 expect(html).toContain('调整项目状态');expect(html).toContain('aria-label="项目状态"');expect(html).toContain('确认项目状态')
 expect(html).toContain('暂停或归档不会删除任何数据')
})

it('上下文确认保留检索追加输入，确认仍需重新勾选',()=>{
 const retrieved:RetrievedContextItem={doc_id:1,source_type:'memory',source_id:'m1',content_hash:'a'.repeat(64),title:'历史约束',content:'保留追加',score:1,bm25_rank:1,vector_rank:null,truncated:false}
 const draft={body:'正文',generated_at:'2026-12-02T00:00:00Z',source_refs:[],source_revision:1}
 const html=renderToStaticMarkup(<FormDraftProvider databasePath="D:/Test/db.sqlite"><ContextConfirmation projectId="p" draft={draft} retrieved={[retrieved]} onRetrieved={()=>{}} onCancel={()=>{}} onSaved={async()=>{}}/></FormDraftProvider>)
 expect(html).toContain('确认并保存上下文快照')
 expect(html).toMatch(/type="checkbox"[^>]*required=""/)
 expect(html).toMatch(/type="submit"[^>]*disabled=""/)
})
