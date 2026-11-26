import type {GitStatus} from '../../shared/data'

export interface GitReadState {
 status:GitStatus|null
 error:string
 loading:boolean
}

// Owned by one mounted Git panel. Native Git reads cannot be cancelled, so
// disposal ignores late results and prevents any further polling.
export function startGitStatusRefresh(read:()=>Promise<GitStatus>, onChange:(state:GitReadState)=>void) {
 let stopped=false, pending=false, active=false
 let status:GitStatus|null=null
 let timer:ReturnType<typeof setTimeout>|undefined
 const foreground=()=>document.visibilityState==='visible' && document.hasFocus()
 function clearTimer(){if(timer!==undefined){clearTimeout(timer);timer=undefined}}
 async function refresh(force=false){
  if(stopped || pending || (!force && !foreground()))return
  clearTimer();pending=true
  onChange({status,error:'',loading:true})
  try {
   const result=await read()
   if(!stopped){status=result;onChange({status,error:'',loading:false})}
  } catch(error) {
   if(!stopped){status=null;onChange({status,error:error instanceof Error?error.message:String(error),loading:false})}
  } finally {
   pending=false
   if(!stopped && foreground())timer=setTimeout(()=>void refresh(),10000)
  }
 }
 function activityChanged(){
  const next=foreground(), wasActive=active
  active=next
  if(!next)clearTimer()
  else if(!wasActive)void refresh()
 }
 window.addEventListener('focus',activityChanged)
 window.addEventListener('blur',activityChanged)
 document.addEventListener('visibilitychange',activityChanged)
 activityChanged()
 return {
  refresh:()=>void refresh(true),
  stop(){
   stopped=true;clearTimer()
   window.removeEventListener('focus',activityChanged)
   window.removeEventListener('blur',activityChanged)
   document.removeEventListener('visibilitychange',activityChanged)
  },
 }
}

export function formatGitCheckedAt(value:string) {
 const date=new Date(value)
 return Number.isNaN(date.getTime())?'未知':date.toLocaleString('zh-CN',{hour12:false})
}
