import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { GitHistoryResults } from '../src/renderer/projects/GitHistory'
import type { GitHistory } from '../src/shared/data'
import { createProjectHubAPI } from '../src/renderer/runtime/bridge'
import { IPC } from '../src/shared/channels'

const history: GitHistory = {
  kind: 'OK', branch: 'main', commit: 'abc1234', message: 'Git 只读历史已刷新', checked_at: '2026-11-19T08:00:00Z',
  commits: [{ id: 'abc1234', short_id: 'abc1234', summary: '实现分页历史', body: '中文说明', author: '测试者', authored_at: '2026-11-19T07:00:00Z', committed_at: '2026-11-19T07:01:00Z', parents: [], files: [{ path: 'src/git.ts', old_path: null, status: 'MODIFIED', insertions: 12, deletions: 2, binary: false }], stats: { files: 1, insertions: 12, deletions: 2, binary_files: 0 } }],
  next_cursor: 'previous', selected_commit: null,
  worktree: { files: [{ path: 'src/new.ts', old_path: null, status: 'UNTRACKED', staged: false, unstaged: false, untracked: true }], summary: { files: 1, staged: 0, unstaged: 0, untracked: 1, truncated: false } },
}
const state = (data: GitHistory | null, error = '') => ({ loading: false, data, error })
it('renders commit summaries, stats, and separately categorized worktree changes', () => {
  const html = renderToStaticMarkup(<GitHistoryResults state={state(history)} onNext={() => {}} onSelect={() => {}} onRetry={() => {}} />)
  for (const text of ['实现分页历史', 'src/git.ts', '未跟踪：1', 'src/new.ts', '下一页']) expect(html).toContain(text)
})
it('does not turn an unavailable history into an empty repository', () => {
  const html = renderToStaticMarkup(<GitHistoryResults state={state({ ...history, kind: 'ERROR', message: 'Git 读取超时', commits: null, next_cursor: null, worktree: null })} onNext={() => {}} onSelect={() => {}} onRetry={() => {}} />)
  expect(html).toContain('无法取得详情，不表示没有提交或工作区干净')
})
it('bridges the narrow read-only channel without adding write capabilities', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true, value: history })
  const api = createProjectHubAPI(invoke)
  const input = { project_id: 'p', before: null, page_size: 20 }
  expect(await api.data.gitHistory(input)).toEqual({ ok: true, value: history })
  expect(invoke).toHaveBeenCalledWith(IPC.gitHistory, input)
})
