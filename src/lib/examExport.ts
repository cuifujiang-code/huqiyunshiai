/**
 * 试卷导出（服务端）
 *
 * Word：走服务端生成真 .docx —— 公式是 Word 原生 OMML，可在 Word 里双击编辑
 *       （前端 HTML→.doc 的旧方案：公式是 LaTeX 源码、且会丢选项）
 * PDF ：走服务端 Puppeteer 渲染 —— 真实可选中文字 + 矢量公式
 *       （前端 html2canvas 截图的旧方案：整页位图，文字不可选）
 */

export interface ExportQuestion {
  number?: number
  content: string
  options?: string[]
  answer?: string
  analysis?: string
  score?: number
  knowledge_point?: string
  difficulty?: string
  source?: string
}

export interface ExportSection {
  question_type: string
  title?: string
  scorePerQuestion?: number
  showAnswer?: boolean
  showAnalysis?: boolean
  questions: ExportQuestion[]
}

export interface ExamExportPayload {
  title: string
  meta?: { subject?: string; grade?: string; duration?: number; totalScore?: number }
  sections: ExportSection[]
  /** 下载弹窗设置：后端导出引擎逐项兑现 */
  download?: {
    answerPosition?: '卷尾' | '题后' | '不显示'
    includeAnalysis?: boolean
    includeKnowledgePoint?: boolean
    includeVideoQr?: boolean
    paperSize?: 'A4' | 'A3'
    format?: 'Word' | 'PDF'
    fontSize?: '五号' | '小四'
  }
}

export interface ExamExportV2Result {
  formulaCount: number
  qrCount: number
  answerPosition: string
}

/** V2 导出：答案位置 / 解析内容 / 视频二维码 / 纸张 / 字号全部由后端兑现 */
export async function exportExamV2(
  payload: ExamExportPayload,
  filename?: string,
): Promise<ExamExportV2Result> {
  const res = await fetch(`${apiBase()}/api/teacher/exam-export/v2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }))
    throw new Error(err.message || `导出失败：HTTP ${res.status}`)
  }
  const result = {
    formulaCount: Number(res.headers.get('X-Formula-Count') || 0),
    qrCount: Number(res.headers.get('X-Qr-Count') || 0),
    answerPosition: decodeURIComponent(res.headers.get('X-Answer-Position') || ''),
  }
  const blob = await res.blob()
  const isPdf = String(payload.download?.format).toLowerCase() === 'pdf'
  const name = filename
    ? filename.replace(/\.(docx|pdf)$/i, '') + (isPdf ? '.pdf' : '.docx')
    : `${payload.title || '试卷'}.${isPdf ? 'pdf' : 'docx'}`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  return result
}

function apiBase(): string {
  return import.meta.env.VITE_TEACHER_API_URL || window.location.origin
}

/**
 * 导出真 .docx（公式可编辑）
 * @returns 公式数量；失败抛错
 */
export async function exportExamToDocx(
  payload: ExamExportPayload,
  filename?: string,
): Promise<number> {
  const res = await fetch(`${apiBase()}/api/teacher/exam-export/docx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }))
    throw new Error(err.message || `导出失败：HTTP ${res.status}`)
  }

  const formulaCount = Number(res.headers.get('X-Formula-Count') || 0)
  const blob = await res.blob()
  const name = filename
    ? filename.endsWith('.docx') ? filename : `${filename}.docx`
    : `${payload.title || '试卷'}.docx`

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  return formulaCount
}
