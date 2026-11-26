import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {TransferPanel} from '../src/renderer/projects/TransferPanel'

it('renders the separate export scopes, formats and template selection control',()=>{
 const html=renderToStaticMarkup(<TransferPanel project="project" onUpdated={async()=>{}}/>)
 expect(html).toContain('完整项目数据（非备份）');expect(html).toContain('计划模板');expect(html).toContain('Markdown');expect(html).toContain('JSON')
 expect(html).toContain('选择计划模板');expect(html).not.toContain('确认导入计划');expect(html).not.toContain('已导入')
})
