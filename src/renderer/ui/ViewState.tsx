import {createContext,useContext,useRef,useState,type ReactNode,type SetStateAction} from 'react'
const Context=createContext<Map<string,unknown>|null>(null)
export function ViewStateProvider({children}:{children:ReactNode}){
 const state=useRef(new Map<string,unknown>())
 return <Context.Provider value={state.current}>{children}</Context.Provider>
}
// 跨页入口在目标页挂载前写入筛选条件，沿用现有页面状态缓存。
export function useSetViewState(){
 const store=useContext(Context)
 return (key:string,value:unknown)=>store?.set(key,value)
}
// UI-only, scoped to this mounted app. No business data or drafts are persisted.
export function useViewState<T>(key:string,initial:T){
 const store=useContext(Context)
 const [value,setValue]=useState<T>(()=>store?.has(key)?store.get(key) as T:initial)
 const latest=useRef(value)
 // Write the cache before scheduling a render: navigation can unmount this page immediately.
 function update(next:SetStateAction<T>){
  const result=typeof next==='function'?(next as (value:T)=>T)(latest.current):next
  latest.current=result;store?.set(key,result);setValue(result)
 }
 return [value,update] as const
}
