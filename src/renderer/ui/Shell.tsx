import {createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react'
import type {ProjectSummary} from '../../shared/projects'
import {Icon,type IconName} from './Icon'
import {useUnsavedChanges} from './UnsavedChanges'
import s from './Shell.module.css'
export type View='history'|'overview'|'workspace'|'tasks'|'requirements'|'handoff'|'decisions'|'memory'|'resources'|'system'|'data'|'eval'
type PageBlock={dirty:boolean;busy:boolean}
const NavigationContext=createContext<{register:(id:symbol,state:PageBlock|null)=>void;request:(action:()=>void)=>void}|null>(null)
export function usePageNavigationBlock(dirty:boolean,busy:boolean){
 const navigation=useContext(NavigationContext),id=useRef(Symbol('page-form'))
 const register=navigation?.register
 useEffect(()=>{register?.(id.current,{dirty,busy});return()=>register?.(id.current,null)},[register,dirty,busy])
}
export function usePageNavigation(){
 const navigation=useContext(NavigationContext)
 return navigation?.request??((action:()=>void)=>action())
}
const links:{id:View;label:string;icon:IconName}[]=[{id:'overview',label:'项目总览',icon:'grid'},{id:'history',label:'执行历史',icon:'clock'},{id:'system',label:'系统信息',icon:'settings'},{id:'eval',label:'模型评测',icon:'card'},{id:'data',label:'备份与恢复',icon:'database'}]
const projectLinks:{id:Extract<View,'workspace'|'tasks'|'requirements'|'handoff'|'decisions'|'memory'|'resources'>;label:string}[]=[
 {id:'workspace',label:'概览'},{id:'tasks',label:'阶段与任务'},{id:'requirements',label:'需求池'},{id:'handoff',label:'交接卡'},
 {id:'decisions',label:'技术决策'},{id:'memory',label:'记忆与恢复'},{id:'resources',label:'资料与 Git'},
]
const projectViews=new Set<View>(projectLinks.map(link=>link.id))
export const viewTitles:Record<View,string>={history:'执行历史与待验收',overview:'项目总览',workspace:'项目概览',resources:'资料与 Git',tasks:'阶段与任务',requirements:'需求池',handoff:'项目交接卡',decisions:'技术决策',memory:'记忆与恢复',system:'系统信息',data:'设置与数据 / 备份与恢复',eval:'模型评测'}
export interface ProjectNavProps {active:View;onNavigate:(view:View)=>void;disabled?:boolean}
interface ShellProps {active:View;projectName:string|null;projects:ProjectSummary[];busy:boolean;breadcrumb:string;onNavigate:(view:View)=>void;onProject:(id:string)=>void;onCurrentProject?:(id:string)=>void;activeProjectId?:string;children:ReactNode}
/** 项目内页签只负责呈现和派发目标，离开保护由宿主回调统一处理。 */
export function ProjectNav({active,onNavigate,disabled=false}:ProjectNavProps){
 return <nav className={s.projectNav} aria-label="项目导航">{projectLinks.map(link=><button key={link.id} type="button" aria-current={active===link.id?'page':undefined} disabled={disabled} className={active===link.id?s.projectNavActive:undefined} onClick={()=>onNavigate(link.id)}>{link.label}</button>)}</nav>
}
export function Shell({active,projectName,projects,busy,breadcrumb,onNavigate,onProject,onCurrentProject,activeProjectId,children}:ShellProps){
 const blocks=useRef(new Map<symbol,PageBlock>())
 const [block,setBlock]=useState<PageBlock>({dirty:false,busy:false})
 const register=useCallback((id:symbol,state:PageBlock|null)=>{
  if(state)blocks.current.set(id,state);else blocks.current.delete(id)
  const all=[...blocks.current.values()]
  const dirty=all.some(value=>value.dirty),saving=all.some(value=>value.busy)
  setBlock(previous=>previous.dirty===dirty&&previous.busy===saving?previous:{dirty,busy:saving})
 },[])
 const guard=useUnsavedChanges(block.dirty,busy||block.busy)
 const disabled=busy||block.busy
 // 历史页的 projectName 是被查看记录的归属，不能据此冒充当前项目；宿主可用 activeProjectId 明确提供当前项目。
 const inferredProjectId=active!=='history'&&projectName?projects.find(project=>project.name===projectName)?.id:''
 const currentProjectId=activeProjectId??inferredProjectId
 const selectedProject=currentProjectId
 const selectedIsActive=projects.find(project=>project.id===currentProjectId)?.status==='ACTIVE'
 const hasProjectRail=Boolean(projectName)&&projectViews.has(active)
 function selectProject(id:string){
  if(!id)return
  guard.request(()=>{
   if(onCurrentProject)onCurrentProject(id)
   else onProject(id)
  })
 }
 function openCurrentProject(){
  if(!currentProjectId||!selectedIsActive)return
  guard.request(()=>{
   if(onCurrentProject)onCurrentProject(currentProjectId)
   else onProject(currentProjectId)
  })
 }
 return <NavigationContext.Provider value={{register,request:guard.request}}><div className={s.app}><a className={s.skipLink} href="#content" onClick={event=>{event.preventDefault();document.getElementById('content')?.focus()}}>跳到主要内容</a><header className={s.mast}>
  <div className={s.mastInner}>
   <div className={s.identity}><span className={s.mark} aria-hidden="true"><i/><i/><i/><i/></span><div><strong>Project Hub</strong><small>你的本地开发中枢</small></div></div>
   <label className={s.projectPicker}><span className={s.srOnly}>当前项目</span><select aria-label="切换当前项目" value={selectedProject} disabled={disabled||!projects.length} onChange={event=>selectProject(event.target.value)}><option value="" disabled>{projects.length?'选择项目':'暂无项目'}</option>{projects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
   <nav aria-label="主导航" className={s.nav}>{links.map(link=><button key={link.id} type="button" aria-label={link.label} aria-current={active===link.id?'page':undefined} title={link.label} disabled={disabled} className={`${s.navButton} ${active===link.id?s.navActive:''}`} onClick={()=>guard.request(()=>onNavigate(link.id))}><Icon name={link.icon}/><span>{link.label}</span></button>)}</nav>
   <span className={s.localTag}>本地优先</span>
  </div>
 </header>{hasProjectRail&&<div className={s.projectRail}><div className={s.frame}><ProjectNav active={active} disabled={disabled} onNavigate={view=>guard.request(()=>onNavigate(view))}/></div></div>}
 <div className={s.mainFrame}><div className={s.contextBar}><div className={s.topBreadcrumb}><span>工作空间</span><span aria-hidden="true">/</span>{projectName&&<><span className={s.projectContext} title={projectName}>{projectName}</span><span aria-hidden="true">/</span></>}<strong title={breadcrumb}>{breadcrumb}</strong></div><div className={s.contextActions}><button type="button" className={s.currentProjectButton} disabled={disabled||!selectedIsActive} onClick={openCurrentProject}>{selectedIsActive?'打开当前项目':'当前项目不可用'}</button><div className={s.localIdentity}><span className={s.avatar}>L</span><span>本地</span></div></div></div><div id="content" className={s.content} tabIndex={-1}>{guard.prompt}{children}</div><footer className={s.appFooter}><span><i className={s.liveDot}/>本地优先 · 实现、验证、验收分开记录</span><span>Windows 桌面版 · 本地运行</span></footer></div></div></NavigationContext.Provider>
}
