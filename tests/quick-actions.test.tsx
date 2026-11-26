import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {taskQuickAction} from '../src/renderer/projects/TaskQuickAction'
import {ResultForm} from '../src/renderer/lifecycle/ResultForm'
import type {Task} from '../src/shared/projects'

const task={id:'task',project_id:'project',status:'PLANNED',work_epoch:1,current_execution_id:null} as Task
it('maps task actions to existing forms without treating VERIFIED as accepted',()=>{
 const action=(status:Task['status'],ready=false)=>taskQuickAction({...task,status},ready)
 expect(action('PLANNED').editor.kind).toBe('task-status')
 expect(action('IN_PROGRESS')).toMatchObject({label:'登记执行',editor:{kind:'flow',section:'results',purpose:'execution'}})
 expect(action('IMPLEMENTED')).toMatchObject({editor:{purpose:'verification'}})
 expect(action('VERIFIED',false)).toMatchObject({label:'补充验证',editor:{purpose:'verification'}})
 expect(action('VERIFIED',true)).toMatchObject({label:'人工验收',editor:{purpose:'acceptance'}})
 expect(action('BLOCKED')).toMatchObject({label:'查看阻塞',editor:{section:'requirements'}})
 for(const status of ['DEFERRED','CANCELLED','ACCEPTED'] as const)expect(action(status)).toMatchObject({label:'查看依据',editor:{section:'history'}})
})
it('rechecks acceptance eligibility and never preselects an acceptance decision',()=>{
 const html=renderToStaticMarkup(<ResultForm flow={{task,snapshots:[],executions:[],verifications:[],acceptances:[]}} initialPurpose="acceptance" onClose={()=>{}} onSaved={async()=>{}}/>)
 expect(html).toContain('当前后端验收前置条件未满足')
 expect(html).toContain('请选择本人的决定')
 expect(html).not.toContain('<option value="PASS" selected')
 expect(html).not.toContain('<input type="checkbox" checked')
})
