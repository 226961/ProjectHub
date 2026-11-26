import type {Task} from '../../shared/projects'
import type {Editor} from './ProjectView'

// 资格只来自后端待验收任务 ID；状态标签 VERIFIED 本身不表示可验收。
export function taskQuickAction(task:Task,ready:boolean):{label:string;editor:Editor}{
 switch(task.status){
  case 'PLANNED':return {label:'开始任务',editor:{kind:'task-status',item:task}}
  case 'IN_PROGRESS':return {label:'登记执行',editor:{kind:'flow',item:task,section:'results',purpose:'execution'}}
  case 'IMPLEMENTED':return {label:'补充验证',editor:{kind:'flow',item:task,section:'results',purpose:'verification'}}
  case 'VERIFIED':return ready
   ?{label:'人工验收',editor:{kind:'flow',item:task,section:'results',purpose:'acceptance'}}
   :{label:'补充验证',editor:{kind:'flow',item:task,section:'results',purpose:'verification'}}
  case 'BLOCKED':return {label:'查看阻塞',editor:{kind:'flow',item:task,section:'requirements'}}
  default:return {label:'查看依据',editor:{kind:'flow',item:task,section:'history'}}
 }
}
