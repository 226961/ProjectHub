import type {HistoryQuery,TaskSearchQuery} from '../../shared/history'
import type {TaskStatus} from '../../shared/projects'
export type HistoryTab='executions'|'pending'|'tasks'
export interface HistoryFilters {project_id:string;task_id:string;keyword:string;outcome:string;from_date:string;to_date:string;page:number;page_size:number}
export const defaultFilters:HistoryFilters={project_id:'',task_id:'',keyword:'',outcome:'',from_date:'',to_date:'',page:1,page_size:50}
export function changeFilters(prior:HistoryFilters,patch:Partial<HistoryFilters>):HistoryFilters {
 return {...prior,...patch,page:1,...(patch.project_id!==undefined&&patch.project_id!==prior.project_id?{task_id:''}:{})}
}
function localDate(value:string,followingDay=false) {
 const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
 if(!match)throw new Error('日期格式不正确')
 const year=Number(match[1]),month=Number(match[2])-1,day=Number(match[3])
 const date=new Date(year,month,day)
 if(date.getFullYear()!==year||date.getMonth()!==month||date.getDate()!==day)throw new Error('日期不存在')
 if(followingDay)date.setDate(date.getDate()+1)
 return date.toISOString()
}
export function filtersToQuery(filters:HistoryFilters,tab:Exclude<HistoryTab,'tasks'>):HistoryQuery {
 if(filters.from_date&&filters.to_date&&filters.from_date>filters.to_date)throw new Error('结束日期不能早于开始日期')
 return {project_id:filters.project_id||null,task_id:filters.task_id||null,keyword:filters.keyword.trim(),page:filters.page,page_size:filters.page_size,
  from_time:filters.from_date?localDate(filters.from_date):null,to_time:filters.to_date?localDate(filters.to_date,true):null,
  ...(tab==='executions'?{outcome:(filters.outcome||null) as HistoryQuery['outcome']}:{}),
 }
}
export interface TaskFilters {project_id:string;phase_id:string;status:TaskStatus|'';keyword:string;page:number;page_size:number}
export const defaultTaskFilters:TaskFilters={project_id:'',phase_id:'',status:'',keyword:'',page:1,page_size:50}
export function changeTaskFilters(prior:TaskFilters,patch:Partial<TaskFilters>):TaskFilters {
 return {...prior,...patch,page:1,...(patch.project_id!==undefined&&patch.project_id!==prior.project_id?{phase_id:''}:{})}
}
export function taskFiltersToQuery(filters:TaskFilters):TaskSearchQuery {
 return {project_id:filters.project_id||null,phase_id:filters.phase_id||null,status:filters.status||null,keyword:filters.keyword.trim(),page:filters.page,page_size:filters.page_size}
}
export interface ReadState<T> {data:T|null;loading:boolean;error:string}
// Native reads cannot be cancelled. Only the most recent mounted request may publish.
export function createLatestRead<T>(publish:(state:ReadState<T>)=>void) {
 let sequence=0,stopped=false
 return {
  async run(read:()=>Promise<T>){
   if(stopped)return
   const current=++sequence;publish({data:null,loading:true,error:''})
   try{const data=await read();if(!stopped&&current===sequence)publish({data,loading:false,error:''})}
   catch(error){if(!stopped&&current===sequence)publish({data:null,loading:false,error:error instanceof Error?error.message:String(error)})}
  },
  cancel(){sequence++},stop(){stopped=true;sequence++},
 }
}
