/**
 * 试卷分析报告导出 API
 *
 * 后端负责：结果 → Markdown → DOCX（Word 原生公式 + 官方表格样式）
 * 前端只负责：把已有的分析结果回传 + 触发浏览器下载
 *
 * ⚠️ 不在前端重新分析 —— AI 额度已经在分析阶段付过了，
 *    导出只是纯格式化。
 */

/** 导出服务探活（导出按钮的可用态依据） */
export async function checkReportExportHealth(): Promise<{
  available: boolean
  message?: string
}> {
  try {
    const res = await fetch('/api/student/paper-analysis/export/health')
    const data = await res.json()
    return { available: Boolean(data?.ok), message: data?.message }
  } catch (e) {
    return { available: false, message: e instanceof Error ? e.message : String(e) }
  }
}

export interface ExportReportResult {
  ok: boolean
  message?: string
  filename?: string
}

/**
 * 导出试卷分析报告（Word）
 * @param result   分析结果（StudentPaperAnalysisPage 的 result state）
 * @param filename 目标文件名
 */
export async function exportAnalysisReport(
  result: unknown,
  filename = '学习诊断报告.docx',
): Promise<ExportReportResult> {
  try {
    const res = await fetch('/api/student/paper-analysis/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result, filename }),
    })

    // 失败时后端返回 JSON
    const ct = res.headers.get('content-type') || ''
    if (!res.ok) {
      let msg = `导出失败（HTTP ${res.status}）`
      if (ct.includes('application/json')) {
        try {
          const j = await res.json()
          msg = j.message || msg
        } catch { /* 忽略 */ }
      }
      return { ok: false, message: msg }
    }

    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    // 延迟释放，避免下载还没开始就失效
    setTimeout(() => URL.revokeObjectURL(url), 20000)
    return { ok: true, filename }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}
