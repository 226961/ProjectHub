import { useState } from 'react'
import type { ProjectDetail } from '../../shared/projects'
import { requirementStatusLabels, type Requirement } from '../../shared/requirements'
import { FormPanel, PriorityField, TextField } from './FormPanel'
import s from './workspace.module.css'
import {useFormDraft} from '../ui/FormDraft'

type Props = { detail: ProjectDetail; onCancel: () => void; onSaved: (id: string) => Promise<void> }
export function RequirementForm({ detail, item, ...callbacks }: Props & { item?: Requirement }) {
  const [data, setData] = useState({ title: item?.title ?? '', description: item?.description ?? '', category: item?.category ?? '', priority: item?.priority ?? 1 })
  const payload = { project_id: detail.project.id, id: item?.id, expected_revision: item?.revision, data }
  const draft=useFormDraft({scope:[detail.project.id,'requirement',item?.id??'new'],values:data,reference:item??null,restore:setData})
  return <FormPanel draft={draft} title={item ? '编辑需求' : '新增需求'} {...callbacks} payload={payload} save={request_id => window.projectHub.requirements.save({ ...payload, request_id })} readReceipt={request_id => window.projectHub.receipts.read({ operation: 'requirement.save', request_id, project_id: payload.project_id })} label="保存需求">
    <p className={s.muted}>所属项目：{detail.project.name}。只填标题即可登记，其他信息可后补。</p>
    <TextField label="需求标题（必填）" value={data.title} onChange={title => setData({ ...data, title })} maxLength={150} required />
    <TextField label="需求描述（可选）" value={data.description} onChange={description => setData({ ...data, description })} multiline maxLength={10000} />
    <TextField label="分类（可选）" value={data.category} onChange={category => setData({ ...data, category })} maxLength={100} />
    <PriorityField value={data.priority} onChange={priority => setData({ ...data, priority })} />
  </FormPanel>
}
export function RequirementStatusForm({ detail, item, ...callbacks }: Props & { item: Requirement }) {
  const [status, setStatus] = useState<'NEW' | 'DEFERRED' | 'REJECTED' | 'HANDLED'>(item.status === 'NEW' ? 'DEFERRED' : 'NEW')
  const [reason, setReason] = useState('')
  const payload = { project_id: detail.project.id, requirement_id: item.id, expected_revision: item.revision, status, reason }
  const draft=useFormDraft({scope:[detail.project.id,'requirement-status',item.id],values:{status,reason},reference:item,restore:input=>{setStatus(input.status);setReason(input.reason)}})
  return <FormPanel draft={draft} title="调整需求状态" {...callbacks} payload={payload} save={request_id => window.projectHub.requirements.transition({ ...payload, request_id })} label="确认需求状态">
    <p>{item.title} · 当前：{requirementStatusLabels[item.status]}</p>
    <label>新需求状态<select aria-label="新需求状态" value={status} onChange={e => setStatus(e.target.value as typeof status)}>{(item.status === 'NEW' ? ['DEFERRED', 'REJECTED', 'HANDLED'] as const : ['NEW'] as const).map(value => <option key={value} value={value}>{requirementStatusLabels[value]}</option>)}</select></label>
    <TextField label={status === 'HANDLED' ? '处理说明（必填）' : '处理说明（可选）'} value={reason} onChange={setReason} multiline maxLength={1000} required={status === 'HANDLED'} />
    <p className={s.muted}>已处理不创建任务，也不代表任务通过验收。可恢复为待处理，不改变项目主线。</p>
  </FormPanel>
}
export function RequirementConversionForm({ detail, item, ...callbacks }: Props & { item: Requirement }) {
  const [data, setData] = useState({ title: item.title, description: item.description, scope: '', non_goals: '', acceptance: '', priority: item.priority, phase_id: null as string | null })
  const payload = { project_id: detail.project.id, requirement_id: item.id, expected_revision: item.revision, data }
  const draft=useFormDraft({scope:[detail.project.id,'requirement-convert',item.id],values:data,reference:item,restore:setData})
  return <FormPanel draft={draft} title="确认需求转任务" {...callbacks} payload={payload} save={request_id => window.projectHub.requirements.convert({ ...payload, request_id })} label="确认转任务">
    <p>来源需求：{item.title}</p><p className={s.muted}>目标项目：{detail.project.name}。确认后创建一项计划中任务，保存来源关联；不会自动改变当前阶段或关注任务。已转需求保留原始内容，后续调整请编辑任务。</p>
    <TextField label="任务标题（必填）" value={data.title} onChange={title => setData({ ...data, title })} required maxLength={150} />
    <label>所属阶段<select aria-label="所属阶段" value={data.phase_id ?? ''} onChange={e => setData({ ...data, phase_id: e.target.value || null })}><option value="">暂不排入阶段</option>{detail.phases.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <TextField label="任务目标与说明" value={data.description} onChange={description => setData({ ...data, description })} multiline maxLength={10000} />
    <div className={s.columns}><TextField label="允许修改范围" value={data.scope} onChange={scope => setData({ ...data, scope })} multiline maxLength={10000} /><TextField label="禁止修改范围" value={data.non_goals} onChange={non_goals => setData({ ...data, non_goals })} multiline maxLength={10000} /></div>
    <TextField label="验收条件" value={data.acceptance} onChange={acceptance => setData({ ...data, acceptance })} multiline maxLength={10000} />
    <PriorityField value={data.priority} onChange={priority => setData({ ...data, priority })} />
  </FormPanel>
}
