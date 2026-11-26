import type {ProjectActionSummary,TaskProgress,TaskStatus} from '../../src/shared/projects'

export function actionSummary():ProjectActionSummary {
 return {memory:null,blocked_tasks:[],open_issue_count:0,open_issues:[]}
}

export function taskProgress(buckets:Partial<Record<TaskStatus,number>>={}):TaskProgress {
 const status_counts={PLANNED:0,IN_PROGRESS:0,BLOCKED:0,IMPLEMENTED:0,VERIFIED:0,ACCEPTED:0,DEFERRED:0,CANCELLED:0,...buckets}
 const task_count=Object.values(status_counts).reduce((total,count)=>total+count,0)
 return {status_counts,task_count,regular_task_count:task_count-status_counts.DEFERRED-status_counts.CANCELLED}
}
