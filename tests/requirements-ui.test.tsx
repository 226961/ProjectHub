import { expect,it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { RequirementPool } from '../src/renderer/projects/RequirementPool'
import type { Requirement } from '../src/shared/requirements'
const base:Requirement={id:'req',project_id:'p',title:'轻量需求',description:'',category:'',priority:1,status:'NEW',converted_task_id:null,revision:1,created_at:'',updated_at:''}
it('provides a quick title-only requirement entry in the project',()=>{
 const html=renderToStaticMarkup(<RequirementPool requirements={[]} onEdit={()=>{}} onTask={()=>{}} />)
 expect(html).toContain('新增需求');expect(html).toContain('只需填写标题')
})
it('converted requirements show the target instead of actions that would rewrite origin',()=>{
 const html=renderToStaticMarkup(<RequirementPool requirements={[{...base,status:'CONVERTED',converted_task_id:'t'}]} onEdit={()=>{}} onTask={()=>{}} />)
 expect(html).toContain('查看关联任务');expect(html).toContain('已转任务')
 expect(html).not.toContain('确认转任务');expect(html).not.toContain('编辑需求');expect(html).not.toContain('调整需求状态')
})
it('unconverted requirements expose edit, status and conversion operations',()=>{
 const html=renderToStaticMarkup(<RequirementPool requirements={[base]} onEdit={()=>{}} onTask={()=>{}} />)
 expect(html).toContain('编辑需求');expect(html).toContain('调整需求状态');expect(html).toContain('转为任务')
})
