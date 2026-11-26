import { useLayoutEffect } from 'react'
import {useViewState} from '../ui/ViewState'
import { priorityLabel } from '../../shared/projects'
import { requirementStatusLabels, type Requirement } from '../../shared/requirements'
import type { Editor } from './ProjectView'
import s from './workspace.module.css'

export function RequirementPool({ requirements, onEdit, onTask, reveal, onRevealHandled, stateKey = 'requirements', filter:externalFilter, onFilter }: {
  requirements: Requirement[]; onEdit: (editor: Editor) => void; onTask: (id: string) => void; reveal?: { id: string } | null; onRevealHandled?:()=>void; stateKey?:string;
  filter?:string;onFilter?:(filter:string)=>void;
}) {
  const [cachedFilter, setCachedFilter] = useViewState(stateKey,'ALL')
  const filter=externalFilter??cachedFilter,setFilter=onFilter??setCachedFilter
  const shown = requirements.filter(r => filter === 'ALL' || r.status === filter)
  const requirement=reveal?requirements.find(item=>item.id===reveal.id):undefined
  const requirementVisible=!!reveal&&shown.some(item=>item.id===reveal.id)
  // 目标可见后再消费请求，避免清除筛选和聚焦在同一帧相互取消。
  useLayoutEffect(() => {
    if(!reveal||!requirementVisible)return
    const target=document.getElementById(`requirement-${reveal.id}`)
    target?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});target?.focus({preventScroll:true})
    onRevealHandled?.()
  },[reveal,requirementVisible,onRevealHandled])
  useLayoutEffect(()=>{
    if(reveal&&requirement&&!requirementVisible)setFilter('ALL')
  },[reveal,requirement,requirementVisible,setFilter])
  return <section className={s.section} aria-label="需求池">
    <div className={s.titleRow}><h2>需求池</h2><button onClick={() => onEdit({ kind: 'requirement' })}>新增需求</button></div>
    <p className={s.muted}>记录当前项目的新想法，只需填写标题。转任务前再确认范围，不自动改变当前主线。</p>
    <label className={s.inlineLabel}>筛选需求状态<select aria-label="筛选需求状态" value={filter} onChange={e => setFilter(e.target.value)}><option value="ALL">全部需求</option>{Object.entries(requirementStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {reveal&&!requirements.some(item=>item.id===reveal.id)&&<p role="alert" className={s.error}>当前项目中未找到这条需求，请刷新后重试。</p>}
    {!shown.length && <p className={s.muted}>{requirements.length ? '没有符合条件的需求。' : '暂时没有需求。新想法先记在这里，不必立刻加入开发计划。'}</p>}
    {shown.map(r => <article id={`requirement-${r.id}`} tabIndex={-1} className={s.task} key={r.id} aria-label={`需求：${r.title}`}>
      <div className={s.titleRow}><h3>{r.title}</h3><span className={s.tag}>{requirementStatusLabels[r.status]}</span></div>
      <p className={s.muted}>{r.category || '未分类'} · {priorityLabel(r.priority)}优先级</p>
      {r.description && <p className={s.pre}>{r.description}</p>}
      <div className={s.actions}>{r.status === 'CONVERTED' && r.converted_task_id ? <>
        <button className={s.secondary} onClick={() => onTask(r.converted_task_id!)}>查看关联任务</button><span className={s.muted}>保留原始需求和转换历史；任务取消不会重置本需求。</span>
      </> : <>
        <button className={s.secondary} onClick={() => onEdit({ kind: 'requirement', item: r })}>编辑需求</button>
        <button className={s.secondary} onClick={() => onEdit({ kind: 'requirement-status', item: r })}>调整需求状态</button>
        {r.status === 'NEW' ? <button onClick={() => onEdit({ kind: 'requirement-convert', item: r })}>转为任务</button> : <span className={s.muted}>恢复为待处理后可转任务。</span>}
      </>}</div>
    </article>)}
  </section>
}
