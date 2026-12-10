import { useEffect, useRef, useState } from 'react'
import type { AiObservabilityStats, Result, SystemStatus } from '../shared/contracts'
import { usePageNavigationBlock } from './ui/Shell'
import { useUnsavedChanges } from './ui/UnsavedChanges'
import styles from './App.module.css'

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

export function SystemPage() {
  const [status, setStatus] = useState<SystemStatus>()
  const [aiStats, setAiStats] = useState<AiObservabilityStats>()
  const [aiStatsError, setAiStatsError] = useState('')
  const aiStatsRequest = useRef(0)
  const [note, setNote] = useState('')
  const [savedNote, setSavedNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [message, setMessage] = useState('正在连接本地数据库…')
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const requestVersion = useRef(0)
  const dirty = loaded && note !== savedNote
  const leave = useUnsavedChanges(dirty, busy)
  usePageNavigationBlock(dirty, busy)
  const retryLoad = () => leave.request(() => { requestVersion.current += 1; void load(requestVersion.current) })

  async function load(version = requestVersion.current) {
    setBusy(true)
    setLoadError('')
    setSaveError('')
    setLoaded(false)
    try {
      const [health, savedNote] = await Promise.all([
        window.projectHub.system.getStatus(),
        window.projectHub.settings.getStartupNote(),
      ])
      if (version !== requestVersion.current) return
      const latestNote = valueOf(savedNote)
      setStatus(valueOf(health))
      setNote(latestNote)
      setSavedNote(latestNote)
      setLoaded(true)
      setMessage('本地数据库已连接。')
    } catch (error) {
      if (version !== requestVersion.current) return
      setLoadError(error instanceof Error ? error.message : '加载失败，请重试。')
      setMessage('尚未连接本地数据库。')
    } finally { if (version === requestVersion.current) setBusy(false) }
  }
  async function loadAiStats() {
    const request = ++aiStatsRequest.current
    setAiStatsError('')
    try {
      const stats = valueOf(await window.projectHub.system.getAiStats())
      if (request === aiStatsRequest.current) setAiStats(stats)
    } catch (error) {
      if (request === aiStatsRequest.current) {
        setAiStatsError(error instanceof Error ? error.message : '读取失败，请重试。')
      }
    }
  }
  useEffect(() => {
    void load()
    void loadAiStats()
    return () => { requestVersion.current += 1; aiStatsRequest.current += 1 }
  }, [])

  async function save() {
    setBusy(true)
    setSaveError('')
    try {
      valueOf(await window.projectHub.settings.setStartupNote({ note }))
      setSavedNote(note)
      setLoadError('')
      setMessage('已保存到 SQLite，可关闭并重新打开应用检查。')
    } catch (error) { setSaveError(error instanceof Error ? error.message : '保存失败，输入已保留。') }
    finally { setBusy(false) }
  }

  return <main className={styles.page}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>LOCAL FIRST · PROJECT HUB</p><h1>系统信息</h1></div>
      <span className={styles.badge}>系统信息 · 本地运行状态</span>
    </header>
    <p className={styles.intro}>当前环境与本地数据库的实际状态。数据位于工程内，正式运行、开发和自动化测试相互隔离。</p>
    <section className={styles.card} aria-labelledby="status-title">
      <h2 id="status-title">运行状态</h2>
      {!loaded && !status && !loadError && <p role="status">正在读取运行状态…</p>}
      {status ? <dl className={styles.grid}>
        <div><dt>应用版本</dt><dd>{status.appVersion}</dd></div>
        <div><dt>运行方式</dt><dd>{status.packaged ? 'Windows 目录包' : '开发环境'}</dd></div>
        <div><dt>运行时</dt><dd>Tauri {status.runtimeVersion}</dd></div>
        <div><dt>WebView2</dt><dd>{status.webviewVersion ?? '未知'}</dd></div>
        <div><dt>SQLite / 结构版本</dt><dd>{status.sqliteVersion} / v{status.schemaVersion}</dd></div>
        <div className={styles.full}><dt>本地数据库</dt><dd className={styles.path}>{status.databasePath}</dd></div>
      </dl> : loadError ? <p role="alert">{loadError}</p> : <p>等待运行状态…</p>}
      {loadError && !status && <button onClick={retryLoad} disabled={busy}>重试连接</button>}
    </section>
    <section className={styles.card} aria-labelledby="ai-stats-title">
      <h2 id="ai-stats-title">AI 调用可观测性</h2>
      {aiStats ? (
        aiStats.total_calls > 0 ? <dl className={styles.grid}>
          <div><dt>累计调用 / 成功</dt><dd>{aiStats.total_calls} / {aiStats.success_calls}（失败 {aiStats.failed_calls}）</dd></div>
          <div><dt>核对首次合规率</dt><dd>{aiStats.check_calls > 0 ? `${aiStats.check_first_pass_rate}%` : '暂无核对'}</dd></div>
          <div><dt>混合检索 / 降级</dt><dd>{aiStats.hybrid_calls} 次混合 / {aiStats.bm25_fallback_calls} 次 BM25</dd></div>
          <div><dt>平均耗时</dt><dd>{aiStats.avg_latency_ms} ms</dd></div>
          <div><dt>累计输入 / 输出 Token</dt><dd>{aiStats.total_input_tokens} / {aiStats.total_output_tokens}</dd></div>
        </dl> : <p className={styles.muted}>尚无 AI 核对或混合检索调用记录。</p>
      ) : aiStatsError ? <>
        <p role="alert" className={styles.error}>调用统计读取失败：{aiStatsError}</p>
        <button onClick={() => void loadAiStats()}>重试读取调用统计</button>
      </> : <p role="status" className={styles.muted}>正在读取调用统计…</p>}
    </section>
    <section className={styles.card} aria-labelledby="storage-title">
      <h2 id="storage-title">持久化检查</h2>
      <p className={styles.muted}>保存一段文字，退出后重新打开。它应仍然存在；这里不会操作你的项目文件。</p>
      {loadError && <p role="alert">本地数据库连接失败，请重试连接；输入会保留。</p>}
      {saveError && <p role="alert" className={styles.error}>保存失败，输入已保留：{saveError}</p>}
      {leave.prompt}
      <label htmlFor="startup-note">检查文字</label>
      <textarea id="startup-note" value={note} maxLength={1000} disabled={!loaded || busy}
        onChange={event => { setNote(event.target.value); setMessage('尚未保存。') }} rows={3} />
      <div className={styles.actions}>
        <button onClick={() => void save()} disabled={!loaded || busy}>{busy ? '处理中…' : '保存检查文字'}</button>
        <span className={styles.muted}>{note.length} / 1000</span>
        {loadError && status && <button onClick={retryLoad} disabled={busy}>重试连接</button>}
      </div>
      <p role="status" aria-live="polite" className={styles.message}>{message}</p>
    </section>
    <footer className={styles.footer}><strong>本地数据可独立备份</strong><span>需要备份或恢复业务记录时，请使用顶部导航的“备份与恢复”。</span></footer>
  </main>
}
