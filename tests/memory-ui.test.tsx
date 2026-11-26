import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {MemoryDetail,MemoryIssue,SessionIndex} from '../src/shared/memory'
import type {ProjectDetail} from '../src/shared/projects'
import type {FlowDetail} from '../src/shared/lifecycle'
import {MemorySummary,MemoryRevisionHistory,MemoryForm,IssueList,IssueForm} from '../src/renderer/memory/MemoryPage'
import {SessionList,SessionForm,SessionAssociations} from '../src/renderer/memory/Sessions'
import {memoryResult,ownedSnapshots} from '../src/renderer/memory/state'
import {ProjectView} from '../src/renderer/projects/ProjectView'
import {actionSummary,taskProgress} from './fixtures/task-progress'

const detail:ProjectDetail={action_summary:actionSummary(),project:{id:'p',name:'当前项目',goal:'沿用项目目标',tech_stack:'React / SQLite',directory:'D:/existing',version:'0.2',tags:[],priority:1,status:'ACTIVE',current_phase_id:null,focus_task_id:null,revision:3,created_at:'',updated_at:''},phases:[],tasks:[{id:'t',project_id:'p',title:'本项目任务',description:'',scope:'',non_goals:'',acceptance:'',phase_id:null,priority:1,status:'PLANNED',block_reason:'',resume_status:null,work_epoch:1,current_execution_id:null,revision:1,created_at:'',updated_at:''}],requirements:[],history:[],progress:taskProgress({PLANNED:1}),phase_progress:{},unassigned_progress:taskProgress({PLANNED:1}),pending_acceptance_task_ids:[]}
const memory:MemoryDetail={memory:{project_id:'p',constraints:'<本地优先>',key_directories:'src/',run_entry:'npm run dev',data_location:'local.sqlite',next_step:'用户记录下一步',revision:2,created_at:'2026-11-12T00:00:00Z',updated_at:'2026-11-12T01:00:00Z'},issues:[],revisions:[]}
const issue:MemoryIssue={id:'i',project_id:'p',title:'缺少记录',details:'<待核对>',resolved:0,revision:1,created_at:'2026-11-12T00:00:00Z',updated_at:'2026-11-12T00:00:00Z'}
const session:SessionIndex={id:'s',project_id:'p',title:'<中断会话>',agent:'Codex',summary:'保留手工摘要',reference:'D:/聊天.txt\nhttps://example.invalid/?x=<raw>',task_id:'t',snapshot_id:'snap',revision:2,created_at:'2026-11-12T00:00:00Z',updated_at:'2026-11-12T00:00:00Z'}
const callbacks={onCancel:()=>{},onSaved:async()=>{}}

it('merges memory and recovery into one project section while keeping the overview compact',()=>{
 const html=renderToStaticMarkup(<ProjectView detail={detail} onEdit={()=>{}} onRefresh={()=>{}}/>)
 expect(html).toContain('记忆与恢复')
 const page=renderToStaticMarkup(<ProjectView detail={detail} section="memory" onEdit={()=>{}} onRefresh={()=>{}}/>)
 expect(page).toContain('正在读取项目记忆');expect(page).not.toContain('选择本次交接的任务')
 // 合并后同一 section 同时渲染项目记忆与上下文恢复两块
 expect(page).toContain('记忆与恢复')
})
it('reuses the existing goal, stack and directory and displays escaped memory fields',()=>{
 const html=renderToStaticMarkup(<MemorySummary project={detail.project} memory={memory.memory} onEdit={()=>{}}/>)
 for(const value of ['沿用项目目标','React / SQLite','D:/existing','&lt;本地优先&gt;','npm run dev','local.sqlite','用户记录下一步'])expect(html).toContain(value)
 expect(html).not.toContain('<本地优先>')
 const empty=renderToStaticMarkup(<MemorySummary project={detail.project} memory={null} onEdit={()=>{}}/>)
 expect(empty).toContain('尚未记录项目记忆');expect(empty).not.toContain('已完成')
})
it('edits only five memory fields with the existing guarded form',()=>{
 const html=renderToStaticMarkup(<MemoryForm projectId="p" item={memory.memory} {...callbacks}/>)
 for(const label of ['约束','关键目录','运行入口','数据位置','下一步'])expect(html).toContain(label)
 expect(html.match(/<textarea/g)).toHaveLength(5);expect(html).toMatch(/maxlength="10000"/i)
 expect(html).not.toContain('项目目标');expect(html).toContain('取消编辑（不保存）')
})
it('keeps every old revision as its saved content rather than displaying the current fields',()=>{
 const old={...memory.memory!,revision:1,next_step:'旧版下一步',constraints:'旧约束'}
 const html=renderToStaticMarkup(<MemoryRevisionHistory revisions={[old,memory.memory!]}/>)
 expect(html).toContain('第 1 版');expect(html).toContain('第 2 版');expect(html).toContain('旧版下一步');expect(html).toContain('旧约束')
})
it('distinguishes open and resolved issues and offers manual edits without discarding their details',()=>{
 const html=renderToStaticMarkup(<IssueList issues={[issue,{...issue,id:'resolved',resolved:1,title:'已修复问题'}]} onEdit={()=>{}}/>)
 expect(html).toContain('未解决');expect(html).toContain('已解决');expect(html).toContain('&lt;待核对&gt;');expect(html).toContain('新增问题')
 const form=renderToStaticMarkup(<IssueForm projectId="p" item={issue} {...callbacks}/>)
 expect(form).toContain('type="checkbox"');expect(form).toContain('已解决');expect(form).toContain('缺少记录');expect(form).toContain('required=""')
})
it('shows stored raw session references and permits copying only nonempty saved references',()=>{
 const html=renderToStaticMarkup(<SessionList sessions={[session,{...session,id:'empty',reference:''}]} tasks={detail.tasks} onEdit={()=>{}}/>)
 expect(html).toContain('&lt;中断会话&gt;');expect(html).toContain('保留手工摘要');expect(html).toContain('&lt;raw&gt;')
 expect(html).toContain('本项目任务');expect(html).toContain('snap');expect(html).toContain('复制已存引用');expect(html).toContain('无已存引用')
 expect(html).not.toContain('href="https://');expect(html).not.toContain('已复制')
})
it('session editing preserves raw references and filters tasks to the owning project',()=>{
 const tasks=[...detail.tasks,{...detail.tasks[0]!,id:'foreign',project_id:'other',title:'其他项目任务'}]
 const html=renderToStaticMarkup(<SessionForm projectId="p" tasks={tasks} item={session} {...callbacks}/>)
 for(const label of ['会话标题','Agent 名称','会话摘要','原始引用','关联任务','关联交接快照'])expect(html).toContain(label)
 expect(html).toContain('本项目任务');expect(html).not.toContain('其他项目任务');expect(html).toContain('D:/聊天.txt')
 expect(html).toContain('正在读取关联任务快照');expect(html).toContain('disabled=""')
})
it('rejects another task or project returned by flow.detail and excludes foreign snapshot options',()=>{
 const flow:FlowDetail={task:detail.tasks[0]!,snapshots:[{id:'own',project_id:'p',task_id:'t',body:'',created_at:'',template_version:'1'},{id:'foreign',project_id:'other',task_id:'t',body:'',created_at:'',template_version:'1'}],executions:[],verifications:[],acceptances:[]}
 expect(ownedSnapshots(flow,'p','t').map(s=>s.id)).toEqual(['own'])
 expect(()=>ownedSnapshots({...flow,task:{...flow.task,project_id:'other'}},'p','t')).toThrow('归属')
 expect(()=>ownedSnapshots({...flow,task:{...flow.task,id:'another'}},'p','t')).toThrow('归属')
 const html=renderToStaticMarkup(<SessionAssociations projectId="p" tasks={detail.tasks} taskId="t" snapshotId="own" snapshots={flow.snapshots} loading={false} error="" onTask={()=>{}} onSnapshot={()=>{}} onRetry={()=>{}}/>)
 expect(html).toContain('value="own"');expect(html).not.toContain('value="foreign"')
})
it('adds a refresh-before-editing hint to revision conflicts while preserving storage failure messages',()=>{
 expect(()=>memoryResult({ok:false,error:{code:'CONFLICT',message:'修订已变化'}})).toThrow('刷新后再编辑')
 expect(()=>memoryResult({ok:false,error:{code:'STORAGE_ERROR',message:'磁盘写入失败'}})).toThrow('磁盘写入失败')
 expect(memoryResult({ok:true,value:{id:'saved'}})).toEqual({id:'saved'})
})
