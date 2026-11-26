import {useEffect,useState} from 'react'
import type {Result} from '../../shared/contracts'
import type {FlowDetail,Snapshot} from '../../shared/lifecycle'
import {createLatestRead,type ReadState} from '../history/query'

export type FormState={dirty:boolean;busy:boolean}
export type FormCallbacks={onCancel:()=>void;onSaved:(id:string)=>Promise<void>;onStateChange?:(dirty:boolean,busy:boolean)=>void}
export const idleForm:FormState={dirty:false,busy:false}
export const formatDate=(value:string)=>value?new Date(value).toLocaleString('zh-CN'):'未记录时间'

export function memoryResult<T>(result:Result<T>):T{
 if(!result.ok)throw new Error(result.error.code==='CONFLICT'?`${result.error.message}。输入已保留，请刷新后再编辑。`:result.error.message)
 return result.value
}

export function ownedSnapshots(flow:FlowDetail,projectId:string,taskId:string):Snapshot[]{
 if(flow.task.project_id!==projectId||flow.task.id!==taskId)throw new Error('关联任务归属不一致，请重新选择本项目任务。')
 return flow.snapshots.filter(snapshot=>snapshot.project_id===projectId&&snapshot.task_id===taskId)
}

// Each read is tied to its current inputs. Native responses arriving after a
// selection change or unmount cannot publish into the new page or editor.
export function useLatestResource<T>(read:()=>Promise<Result<T>>){
 const [attempt,setAttempt]=useState(0)
 const [state,setState]=useState<ReadState<T>&{read:typeof read;attempt:number}>({read,attempt,data:null,loading:true,error:''})
 useEffect(()=>{
  const reader=createLatestRead<T>(next=>setState({...next,read,attempt}))
  void reader.run(async()=>memoryResult(await read()))
  return()=>reader.cancel()
 },[read,attempt])
 const current=state.read===read&&state.attempt===attempt?state:{data:null,loading:true,error:''}
 return {...current,attempt,reload:()=>setAttempt(value=>value+1)}
}
