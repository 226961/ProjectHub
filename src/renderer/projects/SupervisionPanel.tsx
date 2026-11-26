import {useCallback,useEffect,useState} from 'react'
import type {KeyPath,KeyPathCheck,Reminder,SupervisionAPI} from '../../shared/supervision'
import {FormPanel,TextField,unwrap} from './FormPanel'
import {usePageNavigationBlock} from '../ui/Shell'
import s from './workspace.module.css'

type State = Awaited<ReturnType<SupervisionAPI['detail']>>
const pathLabels = {PRESENT:'存在',MISSING:'不存在',INACCESSIBLE:'不可访问',UNKNOWN:'无法判断'}

// 检查结果只属于当前项目根目录和该版本的引用，重新关联目录后不沿用旧结果。
export function SupervisionPanel({id,revision,directory,onReminder}:{id:string;revision:number;directory:string|null;onReminder:(item:Reminder)=>void}) {
  const [data,setData]=useState<State|null>(null),[attempt,setAttempt]=useState(0)
  const load=useCallback(()=>setAttempt(n=>n+1),[])
  useEffect(()=>{
    let live=true
    setData(null)
    void window.projectHub.supervision.detail({project_id:id}).then(next=>{if(live)setData(next)}).catch(error=>{if(live)setData({ok:false,error:{code:'STORAGE_ERROR',message:error instanceof Error?error.message:String(error)}})})
    return()=>{live=false}
  },[id,revision,attempt])
  return <section className={s.section} aria-label="规则监督">
    <div className={s.titleRow}><h2>规则监督</h2><button className={s.secondary} onClick={load}>刷新监督</button></div>
    {data===null?<p role="status">正在读取监督…</p>:!data.ok?<p role="alert">{data.error.message}</p>:<>
      {data.value.reminders.length===0?<p className={s.muted}>当前规则未发现待处理提醒。</p>:data.value.reminders.map(item=><div className={s.phase} key={`${item.code}:${item.id}`}>
        <div className={s.phaseBody}><strong>{item.reason}</strong><p className={s.muted}>{item.level==='WARNING'?'注意':'提示'} · {new Date(item.at).toLocaleString('zh-CN')}</p></div>
        <button className={s.link} onClick={()=>onReminder(item)}>查看依据</button>
      </div>)}
      <KeyPaths key={`${id}:${directory}`} id={id} items={data.value.paths} refresh={load}/>
    </>}
  </section>
}

function KeyPaths({id,items,refresh}:{id:string;items:KeyPath[];refresh:()=>void}){
  const [edit,setEdit]=useState<KeyPath|'new'|null>(null),[checks,setChecks]=useState<Record<string,KeyPathCheck>>({})
  const [busy,setBusy]=useState<string|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('')
  async function check(item:KeyPath){
    setBusy(item.id);setError('')
    try{const result=unwrap(await window.projectHub.supervision.checkPath({project_id:id,id:item.id}));setChecks(old=>({...old,[item.id]:result}))}
    catch(e){setError(String(e))}finally{setBusy(null)}
  }
  // 保存成功的短反馈在本区内显示：登记/编辑都在折叠区里，页面顶部提示看不到。
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),4000);return()=>clearTimeout(timer)},[notice])
  return <details className={s.executionRecord}><summary>关键入口 · {items.length}</summary>
    {error&&<p role="alert" className={s.error}>{error}</p>}
    {items.map(item=>{
      const checked=checks[item.id]?.revision===item.revision?checks[item.id]:null
      return <div className={s.phase} key={item.id}><div className={s.phaseBody}><strong>{item.label}</strong><p className={s.pre}>{item.path}</p>
        <p className={s.muted} role="status">{checked?`${pathLabels[checked.status]} · ${new Date(checked.checked_at).toLocaleString('zh-CN')}${checked.absolute?' · 绝对引用未重定位':''}`:'本次未检查'}</p></div>
        <div className={s.actions}><button className={s.secondary} disabled={busy!==null} onClick={()=>void check(item)}>检查</button><button className={s.link} disabled={edit!==null} onClick={()=>setEdit(item)}>编辑</button></div>
      </div>
    })}
    {edit===null?<button className={s.secondary} disabled={items.length>=20} onClick={()=>setEdit('new')}>登记关键入口</button>:<PathForm key={edit==='new'?'new':edit.id} project={id} item={edit==='new'?undefined:edit} cancel={()=>setEdit(null)} saved={isNew=>{setEdit(null);setNotice(isNew?'关键入口已保存。':'关键入口修改已保存。');refresh()}}/>}
    {/* 提示放在列表和表单之后：登记按钮在折叠区底部，提示若在顶部会滚出视口。 */}
    {notice&&<p role="status" className={s.notice}>{notice}</p>}
  </details>
}

function PathForm({project,item,cancel,saved}:{project:string;item?:KeyPath;cancel:()=>void;saved:(isNew:boolean)=>void}){
  const [label,setLabel]=useState(item?.label??''),[path,setPath]=useState(item?.path??'')
  const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(false)
  usePageNavigationBlock(dirty,busy)
  const payload={project_id:project,id:item?.id,expected_revision:item?.revision,label,path}
  return <FormPanel title={item?'编辑关键入口':'登记关键入口'} heading="h2" onCancel={cancel} onSaved={async()=>saved(!item)} payload={payload} save={request_id=>window.projectHub.supervision.savePath({...payload,request_id})} label="保存入口" onStateChange={(dirty,busy)=>{setDirty(dirty);setBusy(busy)}}>
    <TextField label="入口名称" value={label} onChange={setLabel} required maxLength={100}/>
    <TextField label="本地相对或绝对路径" value={path} onChange={setPath} required maxLength={1000}/>
  </FormPanel>
}
