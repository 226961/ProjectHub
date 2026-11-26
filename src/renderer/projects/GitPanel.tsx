import {useEffect,useRef,useState} from 'react'
import type {ProjectDetail} from '../../shared/projects'
import type {GitHistoryInput} from '../../shared/data'
import {GitHistoryResults,type GitHistoryState} from './GitHistory'
import {formatGitCheckedAt,startGitStatusRefresh,type GitReadState} from './gitStatusRefresh'
import {unwrap} from './FormPanel'
import s from './workspace.module.css'
export function GitPanel({detail,onRefresh}:{detail:ProjectDetail;onRefresh:()=>void}){
 const [git,setGit]=useState<GitReadState>({status:null,error:'',loading:false})
 const [error,setError]=useState(''),[directory,setDirectory]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false)
 const [history,setHistory]=useState<GitHistoryState>({loading:false,data:null,error:''})
 const request=useRef(0)
 const readHistory=async(input:GitHistoryInput)=>unwrap(await window.projectHub.data.gitHistory(input))
 // 原生命令不能取消；请求序号避免较慢的旧分页覆盖新目录或当前详情。
 async function loadHistory(extra:Partial<GitHistoryInput>={}){
  const id=++request.current
  setHistory(current=>({loading:true,data:current.data,error:''}))
  try{const data=await readHistory({project_id:detail.project.id,page_size:20,...extra});if(request.current===id)setHistory({loading:false,data,error:''})}
  catch(error){if(request.current===id)setHistory(current=>({loading:false,data:current.data,error:String(error)}))}
 }
 const refreshRef=useRef<(()=>void)|null>(null)
 const {status}=git, locked=busy||git.loading
 useEffect(()=>{
  if(busy)return
  setGit({status:null,error:'',loading:false})
  request.current+=1
  setHistory({loading:false,data:null,error:''})
  const watcher=startGitStatusRefresh(async()=>unwrap(await window.projectHub.data.git({project_id:detail.project.id})),setGit)
  refreshRef.current=watcher.refresh
  return ()=>{watcher.stop();refreshRef.current=null}
 },[detail.project.id,detail.project.directory,busy])
 async function choose(){setBusy(true);setError('');try{const chosen=unwrap(await window.projectHub.projects.chooseDirectory());if(chosen){setDirectory(chosen);setConfirmed(false)}}catch(e){setError(String(e))}finally{setBusy(false)}}
 async function relink(){setBusy(true);setError('');try{unwrap(await window.projectHub.data.relink({project_id:detail.project.id,expected_revision:detail.project.revision,request_id:crypto.randomUUID(),directory,confirmed_same_project:true}));setDirectory('');onRefresh()}catch(e){setError(String(e))}finally{setBusy(false)}}
 return <section className={s.section} aria-label="Git 与项目路径"><div className={s.titleRow}><h2>Git 与项目路径</h2><button className={s.secondary} disabled={locked} onClick={()=>{setError('');refreshRef.current?.()}}>刷新 Git 只读状态</button></div>
 {status?<><p>{status.message}</p><p className={s.muted}>分支：{status.branch||'—'} · 提交：{status.commit||'—'} · 工作区：{status.dirty===null?'未知':status.dirty?'有未提交变化':'干净'}</p><small>检查时间（本地）：{formatGitCheckedAt(status.checked_at)}{git.loading?' · 刷新中…':''}</small></>:<p>{git.loading?'正在读取…':'暂无结果，不视为干净工作区。'}</p>}
 {(error||git.error)&&<p role="alert" className={s.error}>{error||git.error}</p>}
 <p className={s.muted}>本页在前台时每 10 秒自动刷新，回到窗口立即刷新；切到后台或离开本页后暂停。</p>
 <p className={s.muted}>只读取状态，不提交、切分支或修改文件。目录失效不影响项目记录。</p>
 {!history.data&&!history.loading&&<button className={s.secondary} disabled={busy} onClick={()=>void loadHistory()}>读取提交与工作区详情</button>}
 {(history.data||history.loading||history.error)&&<GitHistoryResults state={history} onNext={()=>void loadHistory({before:history.data?.next_cursor??null})} onSelect={commit=>void loadHistory({commit})} onRetry={()=>void loadHistory()}/>}
 <button className={s.secondary} disabled={locked} onClick={()=>void choose()}>重新关联项目目录</button>
 {directory&&<><p className={s.path}>{directory}</p><label className={s.check}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>我确认这是同一个项目的新目录，只更新关联，不移动源码</label><button disabled={!confirmed||locked} onClick={()=>void relink()}>确认目录关联</button></>}
 </section>
}
