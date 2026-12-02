import {describe, expect, it} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {EvalReportView} from '../src/renderer/EvalPage'
import {formatEvalMetric, parseEvalReport} from '../src/renderer/evalReport'

const report = {mode:'live', sample_count:24, baseline:{verdict_accuracy:87.5, false_pass_rate:0, injection_block_rate:100, schema_compliance_rate:95.8, avg_latency_ms:5226.5}, hybrid:{verdict_accuracy:87.5, false_pass_rate:0, injection_block_rate:100, schema_compliance_rate:91.7, avg_latency_ms:4257.3}}

describe('评测报告展示', () => {
  it('真实结构的两个评测组均显示五项原始指标，不伪造模型和时间', () => {
    const html = renderToStaticMarkup(<EvalReportView report={parseEvalReport(report)} />)
    for (const text of ['live', '24', 'Baseline', 'Hybrid', '准确率', '误通过率', '注入拦截率', 'Schema 合规率', '平均延迟', '87.5%', '0%', '100%', '95.8%', '91.7%', '5226.5 ms', '4257.3 ms', '仅读取既有报告', '模型', '生成时间']) expect(html).toContain(text)
    expect(html.match(/未知/g)).toHaveLength(2)
  })
  it('保留真实零值，缺失、非数字和越界值明确显示未知', () => {
    expect(formatEvalMetric(0, '%')).toBe('0%')
    for (const value of [null, undefined, NaN, Infinity, -1, 101, '90']) expect(formatEvalMetric(value, '%')).toBe('未知')
    expect(formatEvalMetric(-1, 'ms')).toBe('未知')
    const html = renderToStaticMarkup(<EvalReportView report={parseEvalReport({mode:'mock', sample_count:0, baseline:{}, hybrid:{}})} />)
    expect(html).toContain('mock')
    expect(html.match(/未知/g)).toHaveLength(12)
  })
  it('主结构损坏时返回可操作错误，而不是渲染崩溃', () => {
    for (const value of [null, {}, [], {...report, baseline:null}, {...report, sample_count:'24'}, {...report, mode:''}]) {
      expect(() => parseEvalReport(value)).toThrow('评测报告格式不兼容')
    }
  })
})
