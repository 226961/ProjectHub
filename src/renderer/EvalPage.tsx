import { useEffect, useState } from 'react'
import styles from './App.module.css'
import { formatEvalMetric, parseEvalReport, type DisplayEvalReport } from './evalReport'

const metrics = [
  ['准确率', 'verdict_accuracy', '%'],
  ['误通过率', 'false_pass_rate', '%'],
  ['注入拦截率', 'injection_block_rate', '%'],
  ['Schema 合规率', 'schema_compliance_rate', '%'],
  ['平均延迟', 'avg_latency_ms', 'ms'],
] as const

/** 展示已有报告，不启动评测；未知指标不伪造数值。 */
export function EvalReportView({report}: {report: DisplayEvalReport}) {
  return <section className={styles.card} aria-label="评测报告">
    <h2>评测摘要</h2>
    <p className={styles.muted}>仅读取既有报告，不会运行评测。模型和服务变化可能影响结果。</p>
    <dl className={styles.evalMeta}>
      <div><dt>模式</dt><dd>{report.mode}</dd></div>
      <div><dt>样本总数</dt><dd>{report.sampleCount}</dd></div>
      <div><dt>模型</dt><dd>{report.model}</dd></div>
      <div><dt>生成时间</dt><dd>{report.generatedAt}</dd></div>
    </dl>
    <div className={styles.evalTableWrap}>
      <table className={styles.evalTable}>
        <caption>Baseline 与 Hybrid 指标对照</caption>
        <thead><tr><th scope="col">指标</th><th scope="col">Baseline</th><th scope="col">Hybrid</th></tr></thead>
        <tbody>{metrics.map(([label, key, unit]) => <tr key={key}>
          <th scope="row">{label}</th><td>{formatEvalMetric(report.baseline[key], unit)}</td><td>{formatEvalMetric(report.hybrid[key], unit)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}

export function EvalPage() {
  const [report, setReport] = useState<DisplayEvalReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    async function loadReport() {
      try {
        const response = await window.projectHub.system.getEvalReport()
        if (!response.ok) throw new Error(response.error.message)
        setReport(parseEvalReport(response.value))
      } catch (e) {
        setError(e instanceof Error ? e.message : '获取评测报告失败，请检查本地报告后重试。')
      } finally {
        setLoading(false)
      }
    }
    void loadReport()
  }, [])

  return <main className={styles.page}>
    <header className={styles.header}>
      <div><h1>模型评测面板</h1></div>
      <span className={styles.badge}>Eval v3 · 已有报告</span>
    </header>
    {loading ? <p role="status">正在加载评测报告…</p> : error ? <p className={styles.error} role="alert">{error}</p> : report ?
      <EvalReportView report={report} /> : <p>未找到报告。</p>
    }
  </main>
}
