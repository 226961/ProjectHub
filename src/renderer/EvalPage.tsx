import { useEffect, useState } from 'react'
import styles from './App.module.css'
import type { EvalReport } from '../shared/contracts'

export function EvalPage() {
  const [report, setReport] = useState<EvalReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    async function loadReport() {
      try {
        const response = await window.projectHub.system.getEvalReport()
        if (!response.ok) throw new Error(response.error.message)
        setReport(response.value)
      } catch (e) {
        setError(e instanceof Error ? e.message : '获取评测报告失败。')
      } finally {
        setLoading(false)
      }
    }
    void loadReport()
  }, [])

  return <main className={styles.page}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>AI EVALUATION</p><h1>模型评测面板</h1></div>
      <span className={styles.badge}>Eval v3 · 运行状态</span>
    </header>
    {loading ? <p>正在加载评测报告…</p> : error ? <p className={styles.error}>{error}</p> : report ?
      <section className={styles.card}>
        <h2>评测摘要 ({report.mode})</h2>
        <dl className={styles.grid}>
          <div><dt>样本总数</dt><dd>{report.sample_count}</dd></div>
          <div><dt>Hybrid 准确率</dt><dd>{report.hybrid.verdict_accuracy}%</dd></div>
        </dl>
      </section> : <p>未找到报告。</p>
    }
  </main>
}
