import { IPC } from '../../shared/channels'
import type { ProjectHubAPI, Result } from '../../shared/contracts'

export type Invoke = (channel: string, input?: unknown) => Promise<Result<unknown>>

export function createProjectHubAPI(invoke: Invoke): ProjectHubAPI {
  async function call<T>(channel: string, input?: unknown): Promise<Result<T>> {
    try { return await invoke(channel, input) as Result<T> }
    catch { return { ok: false, error: { code: 'STORAGE_ERROR', message: '本地服务连接失败，输入已保留，请重试。' } } }
  }
const api: ProjectHubAPI = {
 receipts:{read:input=>call(IPC.mutationReceipt,input)},
 transfer:{export:input=>call(IPC.transferExport,input),pick:input=>call(IPC.planPick,input),confirm:input=>call(IPC.planConfirm,input),receipt:input=>call(IPC.planReceipt,input)},
 closeout:{draft:input=>call(IPC.closeoutDraft,input),preview:input=>call(IPC.closeoutPreview,input),save:input=>call(IPC.closeoutSave,input),list:input=>call(IPC.closeoutList,input)},
 supervision:{detail:input=>call(IPC.supervisionDetail,input),savePath:input=>call(IPC.keyPathSave,input),checkPath:input=>call(IPC.keyPathCheck,input)},
 memory:{detail:input=>call(IPC.memoryDetail,input),save:input=>call(IPC.memorySave,input),saveIssue:input=>call(IPC.memoryIssueSave,input),sessions:input=>call(IPC.memorySessions,input),saveSession:input=>call(IPC.memorySessionSave,input),copySessionReference:input=>call(IPC.memorySessionCopy,input)},
 context:{draft:input=>call(IPC.contextDraft,input),retrieve:input=>call(IPC.contextRetrieve,input),save:input=>call(IPC.contextSave,input),list:input=>call(IPC.contextList,input),detail:input=>call(IPC.contextDetail,input),copy:input=>call(IPC.contextCopy,input),export:input=>call(IPC.contextExport,input)},
 history:{tasks:input=>call(IPC.historyTasks,input),executions:input=>call(IPC.historyExecutions,input),pendingAcceptance:input=>call(IPC.pendingAcceptance,input)},
 decisions:{list:input=>call(IPC.listDecisions,input),detail:input=>call(IPC.decisionDetail,input),save:input=>call(IPC.saveDecision,input)},
 flow:{detail:input=>call(IPC.flowDetail,input),draft:input=>call(IPC.flowDraft,input),saveSnapshot:input=>call(IPC.saveSnapshot,input),copySnapshot:input=>call(IPC.copySnapshot,input),copyReferences:input=>call(IPC.copyReferences,input),exportSnapshot:input=>call(IPC.exportSnapshot,input),record:input=>call(IPC.recordExecution,input),recordReceipt:input=>call(IPC.recordReceipt,input),
  checkEvidence:input=>call(IPC.aiCheck,input),saveGitBaseline:input=>call(IPC.gitBaseline,input),compareGit:input=>call(IPC.gitCompare,input),linkCommit:input=>call(IPC.commitLink,input),relateVerification:input=>call(IPC.verificationRelation,input),
  observeGit:input=>call(IPC.gitObserve,input),reviewGit:input=>call(IPC.gitReview,input),pickFingerprint:input=>call(IPC.fingerprintPick,input),recheckFingerprint:input=>call(IPC.fingerprintCheck,input)},
 data:{backup:()=>call(IPC.backup),chooseRestore:()=>call(IPC.restorePreview),restore:input=>call(IPC.restore,input),git:input=>call(IPC.git,input),gitHistory:input=>call(IPC.gitHistory,input),relink:input=>call(IPC.relink,input),recent:()=>call(IPC.recent)},
  requirements: {
    save: input => call(IPC.saveRequirement, input),
    transition: input => call(IPC.transitionRequirement, input),
    convert: input => call(IPC.convertRequirement, input),
  },
  projects: {
    list: () => call(IPC.listProjects),
    detail: input => call(IPC.projectDetail, input),
    saveProject: input => call(IPC.saveProject, input),
    savePhase: input => call(IPC.savePhase, input),
    saveTask: input => call(IPC.saveTask, input),
    setProjectStatus: input => call(IPC.projectStatus, input),
    setMainline: input => call(IPC.mainline, input),
    transitionTask: input => call(IPC.taskTransition, input),
    chooseDirectory: () => call(IPC.chooseDirectory),
  },
  system: {
    getStatus: () => call(IPC.systemStatus),
    getAiStats: input => call(IPC.systemAiStats, input),
    getEvalReport: () => call('system:eval-report'),
  },
  settings: {
    getStartupNote: () => call(IPC.getStartupNote),
    setStartupNote: input => call(IPC.setStartupNote, input),
  },
}

  return api
}
