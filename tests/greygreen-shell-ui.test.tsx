import {expect,it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import type {ProjectSummary} from '../src/shared/projects'
import {ProjectNav,Shell} from '../src/renderer/ui/Shell'

const project = {id:'project-1',name:'一个很长的项目名称用于验证下拉选择不会撑破顶部导航'} as ProjectSummary

it('renders the grey-green project rail with all existing tab meanings',()=>{
 const html=renderToStaticMarkup(<ProjectNav active="tasks" onNavigate={()=>{}}/>)
 expect(html).toContain('aria-label="项目导航"')
 for(const label of ['概览','阶段与任务','需求池','交接卡','技术决策','记忆与恢复','资料与 Git'])expect(html).toContain(label)
 expect(html).toContain('aria-current="page"')
})

it('keeps global navigation, project selection, and project rail accessible',()=>{
 const html=renderToStaticMarkup(<Shell active="workspace" projectName={project.name} activeProjectId={project.id} projects={[project]} busy={false} breadcrumb="项目概览" onNavigate={()=>{}} onProject={()=>{}}><p>main content</p></Shell>)
 expect(html).toContain('aria-label="主导航"')
 expect(html).toContain('aria-label="切换当前项目"')
 expect(html).toContain(project.name)
 expect(html).toContain('class="_projectRail')
 expect(html).toContain('href="#content"')
})

it('does not label a paused or archived project as an available current project',()=>{
 const html=renderToStaticMarkup(<Shell active="workspace" projectName={project.name} activeProjectId={project.id} projects={[{...project,status:'PAUSED'}]} busy={false} breadcrumb="项目概览" onNavigate={()=>{}} onProject={()=>{}}><p>main content</p></Shell>)
 expect(html).toContain('当前项目不可用')
 expect(html).not.toContain('打开当前项目')
})

it('keeps the default overview usable without a current project',()=>{
 const html=renderToStaticMarkup(<Shell active="overview" projectName={null} projects={[]} busy={false} breadcrumb="项目总览" onNavigate={()=>{}} onProject={()=>{}}><p>main content</p></Shell>)
 expect(html).toContain('项目总览')
 expect(html).toContain('暂无项目')
 expect(html).not.toContain('class="_projectRail')
})
