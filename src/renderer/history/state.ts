import {useEffect,useLayoutEffect,useMemo,useState,type RefObject,type SetStateAction} from 'react'
import {useViewState} from '../ui/ViewState'
import {createLatestRead,type ReadState} from './query'

type PageFilters={page:number;page_size:number}

type HistoryTableOptions<TFilters extends PageFilters,TData extends {total:number}>={
 filters:TFilters
 setFilters:(next:SetStateAction<TFilters>)=>void
 initialFilters:TFilters
 scroll:number
 setScroll:(next:SetStateAction<number>)=>void
 rememberScroll?:RefObject<(()=>void)|null>
 read:()=>Promise<TData>
 changeFilters:(prior:TFilters,patch:Partial<TFilters>)=>TFilters
 retry:number
}

export function useHistoryTable<TFilters extends PageFilters,TData extends {total:number}>({filters,setFilters,initialFilters,scroll,setScroll,rememberScroll,read,changeFilters,retry}:HistoryTableOptions<TFilters,TData>){
 const [state,setState]=useState<ReadState<TData>>({data:null,loading:true,error:''})
 const reader=useMemo(()=>createLatestRead<TData>(setState),[])
 useEffect(()=>{
  void reader.run(read)
  return ()=>reader.cancel()
 },[reader,filters,read,retry])
 useLayoutEffect(()=>{
  if(!rememberScroll)return
  rememberScroll.current=()=>setScroll(document.getElementById('content')?.scrollTop??0)
  return()=>{rememberScroll.current=null}
 },[rememberScroll,setScroll])
 useLayoutEffect(()=>{
  if(state.loading)return
  const frame=requestAnimationFrame(()=>document.getElementById('content')?.scrollTo({top:scroll}))
  return()=>cancelAnimationFrame(frame)
 },[state.loading,scroll])
 function change(patch:Partial<TFilters>){
  setScroll(0)
  setFilters(prior=>changeFilters(prior,patch))
 }
 function page(value:number){
  setScroll(0)
  setFilters(prior=>({...prior,page:value}))
 }
 function reset(){
  setScroll(0)
  setFilters({...initialFilters})
 }
 return {state,pages:Math.max(1,Math.ceil((state.data?.total??0)/filters.page_size)),change,page,reset}
}

type FilterOptionsState<T>={items:T[];loading:boolean;error:string}

export function useHistoryFilterOptions<T>(projectId:string,retry:number,read:()=>Promise<T[]>):FilterOptionsState<T>{
 const [state,setState]=useState<FilterOptionsState<T>>({items:[],loading:false,error:''})
 useEffect(()=>{
  let active=true
  setState({items:[],loading:Boolean(projectId),error:''})
  if(!projectId)return()=>{active=false}
  void read().then(items=>{if(active)setState({items,loading:false,error:''})}).catch(error=>{if(active)setState({items:[],loading:false,error:error instanceof Error?error.message:String(error)})})
  return()=>{active=false}
 },[projectId,retry,read])
 return state
}

export function useHistoryFilters<TFilters>(key:string,initial:TFilters){
 const [filters,setFilters]=useViewState<TFilters>(key,{...initial})
 const [scroll,setScroll]=useViewState(`${key}.scroll`,0)
 return {filters,setFilters,scroll,setScroll}
}
