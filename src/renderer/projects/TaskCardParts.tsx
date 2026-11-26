import type {Task} from '../../shared/projects'
import type {Requirement} from '../../shared/requirements'
import type {Editor} from './ProjectView'
import {taskQuickAction} from './TaskQuickAction'

type TaskSourcesProps = {
 task:Task
 requirements:Requirement[]
 onRequirement:(id:string)=>void
 className?:string
 buttonClass?:string
 buttonType?:'button'
}

/** 渲染任务关联的来源需求；两种任务布局只通过样式参数保留各自外观。 */
export function TaskSources({task,requirements,onRequirement,className,buttonClass,buttonType}:TaskSourcesProps){
 return requirements.filter(requirement=>requirement.converted_task_id===task.id).map(requirement=><p className={className} key={requirement.id}>来源需求：<button type={buttonType} className={buttonClass} onClick={()=>onRequirement(requirement.id)}>{requirement.title}</button></p>)
}

type TaskActionsProps = {
 task:Task
 ready:boolean
 onEdit:(editor:Editor)=>void
 className?:string
 secondaryClass?:string
 linkClass?:string
 buttonType?:'button'
}

/** 渲染任务快捷操作；一次计算首个快捷动作，避免布局分支重复求值。 */
export function TaskActions({task,ready,onEdit,className,secondaryClass,linkClass,buttonType}:TaskActionsProps){
 const quickAction=taskQuickAction(task,ready)
 return <div className={className}>
  <button type={buttonType} onClick={()=>onEdit(quickAction.editor)}>{quickAction.label}</button>
  <button type={buttonType} className={secondaryClass} onClick={()=>onEdit({kind:'flow',item:task,section:'requirements'})}>查看任务详情</button>
  <button type={buttonType} className={secondaryClass} onClick={()=>onEdit({kind:'task',item:task})}>编辑任务</button>
  <button type={buttonType} className={linkClass} onClick={()=>onEdit({kind:'task-status',item:task})}>调整任务状态</button>
 </div>
}
