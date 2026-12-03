// 报告来自本地文件，不能把桥接返回的未知 JSON 当成可信合同。
export type EvalArm = { [key: string]: unknown }
export type DisplayEvalReport = { mode: string; sampleCount: number; model: string; generatedAt: string; baseline: EvalArm; hybrid: EvalArm }

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 检查报告主结构；缺失的单项指标在界面显示为未知。 */
export function parseEvalReport(value: unknown): DisplayEvalReport {
  if (!object(value) || typeof value.mode !== 'string' || !value.mode.trim() ||
      typeof value.sample_count !== 'number' || !Number.isInteger(value.sample_count) || value.sample_count < 0 ||
      !object(value.baseline) || !object(value.hybrid)) {
    throw new Error('评测报告格式不兼容，请检查报告内容或重新生成。')
  }
  return {
    mode: value.mode,
    sampleCount: value.sample_count,
    model: typeof value.model === 'string' && value.model.trim() ? value.model : '未知',
    generatedAt: typeof value.generated_at === 'string' && value.generated_at.trim() ? value.generated_at : '未知',
    baseline: value.baseline,
    hybrid: value.hybrid,
  }
}

/** 只展示有效数字；0 是真实数值，缺失或越界不能显示成 0。 */
export function formatEvalMetric(value: unknown, unit: '%' | 'ms'): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (unit === '%' && value > 100)) return '未知'
  return unit === '%' ? `${value}%` : `${value} ms`
}
