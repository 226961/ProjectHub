import type {GitCommit,GitHistory} from '../../shared/data'
import s from './workspace.module.css'

export interface GitHistoryState {loading:boolean;data:GitHistory|null;error:string}
const readableStatus:Record<string,string>={UNTRACKED:'未跟踪',STAGED:'已暂存',UNSTAGED:'未暂存',MIXED:'已暂存且有未暂存变化'}

/** 提交详情只展开已保存的 Git 读取结果，不提供任何仓库写操作。 */
function Commit({record}:{record:GitCommit}){
 return <details className={s.evidenceCard}>
  <summary>{record.summary} · {record.short_id}</summary>
  <p className={s.muted}>{record.author} · 提交时间：{new Date(record.committed_at).toLocaleString('zh-CN')}</p>
  {record.body&&<p className={s.pre}>{record.body}</p>}
  <p className={s.muted}>变更文件 {record.stats.files} · 新增 {record.stats.insertions} 行 · 删除 {record.stats.deletions} 行{record.stats.binary_files>0?` · 二进制 ${record.stats.binary_files}`:''}</p>
  {record.files.length>0?<ul>{record.files.map(file=><li key={`${file.old_path}-${file.path}`}><span className={s.path}>{file.path}</span>{file.binary?' · 二进制':` · +${file.insertions} / −${file.deletions}`}</li>)}</ul>:<p className={s.muted}>无文件变化或未记录文件统计。</p>}
 </details>
}

export function GitHistoryResults({state,onNext,onSelect,onRetry}:{state:GitHistoryState;onNext:()=>void;onSelect:(id:string)=>void;onRetry:()=>void}){
 const {data,loading,error}=state
 return <section className={s.section} aria-label="Git 提交与工作区详情">
  <div className={s.titleRow}><h2>提交与工作区详情</h2><button className={s.secondary} disabled={loading} onClick={onRetry}>{state.data?'刷新详情':'重试读取详情'}</button></div>
  <p className={s.muted}>按需读取，不参与每 10 秒自动刷新；每页 20 条。详情失败不影响项目管理。</p>
  {error&&<p role="alert" className={s.error}>{error}</p>}
  {loading&&<p>正在读取 Git 详情…</p>}
  {data&&<><p>{data.message}</p>{(!data.commits&&!data.selected_commit)?<p className={s.muted}>{data.kind==='NO_COMMITS'?'仓库尚无提交。当前工作区状态如下。':'无法取得详情，不表示没有提交或工作区干净。'}</p>:<>
   {data.worktree&&<div><h3>当前工作区</h3><p className={s.muted}>已暂存：{data.worktree.summary.staged} · 未暂存：{data.worktree.summary.unstaged} · 未跟踪：{data.worktree.summary.untracked}</p>
    {data.worktree.summary.truncated&&<p className={s.warning}>变化文件较多，仅展示前 1000 项；统计可能重复计入同时有两类变化的文件。</p>}
    {data.worktree.files.length===0?<p className={s.muted}>当前未检测到已暂存、未暂存或未跟踪变化。</p>:<ul>{data.worktree.files.map(file=><li key={file.path}><strong>{readableStatus[file.status]??file.status}</strong>：<span className={s.path}>{file.path}</span></li>)}</ul>}
   </div>}
   {data.selected_commit?<Commit record={data.selected_commit}/>:data.commits&&<><h3>提交记录</h3>{data.commits.length===0?<p className={s.muted}>本页没有更多提交。</p>:data.commits.map(record=><div key={record.id}><Commit record={record}/><button className={s.secondary} onClick={()=>onSelect(record.id)}>单独查看此提交</button></div>)}
    <button className={s.secondary} disabled={loading||!data.next_cursor} onClick={onNext}>下一页</button>{!data.next_cursor&&data.commits.length>0&&<span className={s.muted}> 已到最早提交。</span>}
   </>}
  </>}</>}
 </section>
}
