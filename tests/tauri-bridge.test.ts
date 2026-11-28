import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/channels'
import { createProjectHubAPI } from '../src/renderer/runtime/bridge'

describe('runtime-independent API bridge', () => {
  it('maps all registered methods exactly once and keeps the Result payload', async () => {
    const invoke = vi.fn(async (_channel: string, _input?: unknown) => ({ ok: true as const, value: null }))
    const api = createProjectHubAPI(invoke)
    const mappings = [
      [api.receipts.read, IPC.mutationReceipt],
      [api.memory.detail, IPC.memoryDetail], [api.memory.save, IPC.memorySave], [api.memory.saveIssue, IPC.memoryIssueSave],
      [api.memory.sessions, IPC.memorySessions], [api.memory.saveSession, IPC.memorySessionSave], [api.memory.copySessionReference, IPC.memorySessionCopy],
      [api.context.draft, IPC.contextDraft], [api.context.retrieve, IPC.contextRetrieve], [api.context.save, IPC.contextSave], [api.context.list, IPC.contextList],
      [api.context.detail, IPC.contextDetail], [api.context.copy, IPC.contextCopy], [api.context.export, IPC.contextExport],
      [api.history.tasks, IPC.historyTasks],
      [api.transfer.export, IPC.transferExport], [api.transfer.pick, IPC.planPick], [api.transfer.confirm, IPC.planConfirm], [api.transfer.receipt, IPC.planReceipt],
      [api.closeout.draft, IPC.closeoutDraft], [api.closeout.preview, IPC.closeoutPreview], [api.closeout.save, IPC.closeoutSave], [api.closeout.list, IPC.closeoutList],
      [api.supervision.detail, IPC.supervisionDetail], [api.supervision.savePath, IPC.keyPathSave], [api.supervision.checkPath, IPC.keyPathCheck],
      [api.system.getStatus, IPC.systemStatus],
      [api.system.getAiStats, IPC.systemAiStats],
      [api.settings.getStartupNote, IPC.getStartupNote], [api.settings.setStartupNote, IPC.setStartupNote],
      [api.projects.list, IPC.listProjects], [api.projects.detail, IPC.projectDetail],
      [api.projects.saveProject, IPC.saveProject], [api.projects.savePhase, IPC.savePhase],
      [api.projects.saveTask, IPC.saveTask], [api.projects.setProjectStatus, IPC.projectStatus],
      [api.projects.setMainline, IPC.mainline], [api.projects.transitionTask, IPC.taskTransition],
      [api.projects.chooseDirectory, IPC.chooseDirectory],
      [api.requirements.save, IPC.saveRequirement], [api.requirements.transition, IPC.transitionRequirement],
      [api.requirements.convert, IPC.convertRequirement],
      [api.decisions.list, IPC.listDecisions], [api.decisions.detail, IPC.decisionDetail], [api.decisions.save, IPC.saveDecision],
      [api.flow.detail, IPC.flowDetail], [api.flow.draft, IPC.flowDraft], [api.flow.saveSnapshot, IPC.saveSnapshot],
      [api.flow.copySnapshot, IPC.copySnapshot], [api.flow.copyReferences, IPC.copyReferences], [api.flow.exportSnapshot, IPC.exportSnapshot], [api.flow.record, IPC.recordExecution], [api.flow.recordReceipt, IPC.recordReceipt], [api.flow.checkEvidence, IPC.aiCheck],
      [api.flow.saveGitBaseline, IPC.gitBaseline], [api.flow.compareGit, IPC.gitCompare], [api.flow.linkCommit, IPC.commitLink], [api.flow.relateVerification, IPC.verificationRelation],
      [api.flow.observeGit, IPC.gitObserve], [api.flow.reviewGit, IPC.gitReview], [api.flow.pickFingerprint, IPC.fingerprintPick], [api.flow.recheckFingerprint, IPC.fingerprintCheck],
      [api.history.executions, IPC.historyExecutions], [api.history.pendingAcceptance, IPC.pendingAcceptance],
      [api.data.backup, IPC.backup], [api.data.chooseRestore, IPC.restorePreview], [api.data.restore, IPC.restore],
      [api.data.git, IPC.git], [api.data.gitHistory, IPC.gitHistory], [api.data.relink, IPC.relink], [api.data.recent, IPC.recent],
    ] as const
    expect(mappings).toHaveLength(Object.keys(IPC).length)
    expect(new Set(mappings.map(([, channel]) => channel))).toEqual(new Set(Object.values(IPC)))
    for (const [method, channel] of mappings) {
      expect(await (method as (input?: unknown) => Promise<unknown>)()).toEqual({ ok: true, value: null })
      expect(invoke).toHaveBeenLastCalledWith(channel, undefined)
    }
    const input = { note: '中文🙂' }
    await api.settings.setStartupNote(input)
    expect(invoke).toHaveBeenLastCalledWith(IPC.setStartupNote, input)
  })
  it('copies only the saved reference identity and preserves native failure for retry', async () => {
    const input = {project_id:'p',task_id:'t',execution_id:'e',verification_id:'v'}
    const denied = {ok:false as const,error:{code:'STORAGE_ERROR' as const,message:'剪贴板写入失败'}}
    const invoke = vi.fn().mockResolvedValueOnce(denied).mockResolvedValueOnce({ok:true,value:null})
    const api = createProjectHubAPI(invoke)
    expect(await api.flow.copyReferences(input)).toEqual(denied)
    expect(await api.flow.copyReferences(input)).toEqual({ok:true,value:null})
    expect(invoke).toHaveBeenLastCalledWith('flow:references-copy',input)
  })
  it('preserves false cancellation and domain errors; transport rejection is not success', async () => {
    const denied = { ok: false as const, error: { code: 'CONFLICT' as const, message: '冲突' } }
    const invoke = vi.fn().mockResolvedValueOnce({ ok: true, value: false }).mockResolvedValueOnce(denied)
      .mockRejectedValueOnce(new Error('native transport unavailable'))
    const api = createProjectHubAPI(invoke)
    expect(await api.flow.exportSnapshot({ project_id: 'p', task_id: 't', snapshot_id: 's' })).toEqual({ ok: true, value: false })
    expect(await api.projects.list()).toEqual(denied)
    const result = await api.projects.list()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('STORAGE_ERROR')
  })
})
