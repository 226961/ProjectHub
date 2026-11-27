import {useEffect,useLayoutEffect,useRef,type ReactNode} from 'react'
import type {HistoryEntry} from '../../shared/projects'
import type {RecordPurpose} from './ResultForm'
export type TaskSection='requirements'|'results'|'history'
import {FlowPanel,type FlowPanelHandle} from './FlowPanel'
import s from './TaskInspector.module.css'

export interface TaskInspectorProps {
 projectId:string
 taskId:string
 title?:string
 phaseName?:string
 revision?:number
 readOnly?:boolean
 initialSection?:TaskSection
 initialPurpose?:RecordPurpose
 targetExecutionId?:string
 history?:HistoryEntry[]
 onClose:()=>void
 onChanged?:()=>Promise<void>
 onEditTask?:()=>void
 onChangeStatus?:()=>void
 restoreFocus?:()=>void
}

/** 右侧检验舱的宿主；具体表单和证据仍由 FlowPanel 负责，避免复制保存状态机。 */
export function TaskInspector({projectId,taskId,title,phaseName,revision,readOnly=false,initialSection='requirements',initialPurpose, targetExecutionId,history=[],onClose,onChanged,onEditTask,onChangeStatus,restoreFocus}:TaskInspectorProps){
 const closeRef=useRef<HTMLDivElement>(null),panelRef=useRef<FlowPanelHandle>(null)
 const closeAndRestore=()=>{onClose();requestAnimationFrame(()=>{if(restoreFocus)restoreFocus();else document.getElementById(`task-${taskId}`)?.focus({preventScroll:true})})}
 useEffect(()=>{closeRef.current?.focus({preventScroll:true})},[projectId,taskId])
 useEffect(()=>{
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.isComposing)return
   event.preventDefault();panelRef.current?panelRef.current.requestClose():closeAndRestore()
  }
  window.addEventListener('keydown',onKeyDown)
  return()=>window.removeEventListener('keydown',onKeyDown)
 })
 const content= <>
  <header className={s.inspectorHeader} ref={closeRef} tabIndex={-1}>
   <div><h2>{title||'任务检验舱'}</h2><p>{[phaseName,revision===undefined?null:`修订 ${revision}`,readOnly?'历史只读':null].filter(Boolean).join(' · ')}</p></div>
  </header>
  <div className={s.inspectorBody}>
   <FlowPanel panelRef={panelRef} key={`${projectId}:${taskId}:${readOnly?'readonly':''}:${initialSection}:${initialPurpose??''}:${targetExecutionId??''}`} projectId={projectId} taskId={taskId} onClose={closeAndRestore} onChanged={onChanged} onEditTask={onEditTask} onChangeStatus={onChangeStatus} initialSection={initialSection} initialPurpose={initialPurpose} history={history} targetExecutionId={targetExecutionId} readOnly={readOnly} closeLabel="关闭检验舱"/>
  </div>
 </>
 return <aside className={s.inspector} aria-label="任务检验舱">{content}</aside>
}

export interface InspectorWorkspaceProps {children:ReactNode;inspector:ReactNode;anchor?:HTMLElement|null}
export function InspectorWorkspace({children,inspector,anchor}:InspectorWorkspaceProps){
 const hasInspector=Boolean(inspector),workspaceRef=useRef<HTMLDivElement>(null),inspectorRef=useRef<HTMLDivElement>(null)
 const anchored=hasInspector&&Boolean(anchor)
 useLayoutEffect(()=>{
  if(!hasInspector||!anchor||!workspaceRef.current||!inspectorRef.current||window.matchMedia('(max-width: 820px)').matches)return
  let frame=0
  const align=()=>{
   frame=0
   if(!anchor.isConnected||!workspaceRef.current)return
   const workspace=workspaceRef.current
   const delta=anchor.getBoundingClientRect().top-workspace.getBoundingClientRect().top
   if(Math.abs(delta)>1)workspace.style.setProperty('--inspector-anchor-offset',`${delta}px`)
  }
  const initialFrame=requestAnimationFrame(()=>anchor.scrollIntoView({block:'nearest'}))
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(align)}
  const observer=new ResizeObserver(schedule)
  observer.observe(anchor)
  observer.observe(inspectorRef.current)
  schedule()
  return()=>{observer.disconnect();cancelAnimationFrame(initialFrame);if(frame)cancelAnimationFrame(frame)}
 },[anchor,hasInspector])
 return <div ref={workspaceRef} className={`${s.workspace}${hasInspector?` ${s.withInspector}`:''}${anchored?` ${s.anchored}`:''}`}><div className={s.main}>{children}</div>{inspector&&(anchored?<div ref={inspectorRef} className={s.inspectorSlot}>{inspector}</div>:inspector)}</div>
}
