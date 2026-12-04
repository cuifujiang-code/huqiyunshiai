/**
 * 辅导书 Word 导入 —— 异步任务 API 客户端
 *
 * ⚠️ 重型清洗全部在后端执行，前端只做「提交 → 轮询 → 展示结果」。
 *    这是硬性约束：页面脚本里不允许跑 OCR / 长文档解析。
 */
import { buildTeacherRootApiUrl } from './apiBase'
import type { BookChapter } from '../types/teacher'
import type { BookDocxCleanStats } from './bookDocxClean'

export interface BookImportProgress {
  taskId: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'partial'
  error_message?: string
  file_name?: string
  chapters?: BookChapter[] | null
  cleanStats?: BookDocxCleanStats | null
  cleanSummary?: string
  imageCount?: number
  formulaCount?: number
  formulaImagesExtracted?: number
  formulaImagesConvertedToPng?: number
}

/** 提交 DOCX 清洗任务，立即返回 taskId */
export async function submitBookImport(
  teacherId: string,
  file: File,
): Promise<{ taskId: string }> {
  const buf = await file.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  const docxBase64 = btoa(binary)

  const res = await fetch(buildTeacherRootApiUrl('teacher/book/docx-import/submit'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ teacherId, docxBase64, fileName: file.name }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.taskId) {
    throw new Error(data?.message || data?.error || `提交失败（HTTP ${res.status}）`)
  }
  return { taskId: data.taskId }
}

/** 轮询任务状态 */
export async function fetchBookImportStatus(
  teacherId: string,
  taskId: string,
): Promise<BookImportProgress> {
  const url = `${buildTeacherRootApiUrl('teacher/book/docx-import/status')}?teacherId=${encodeURIComponent(teacherId)}&taskId=${encodeURIComponent(taskId)}`
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.success) {
    throw new Error(data?.message || data?.error || `查询失败（HTTP ${res.status}）`)
  }
  return data.progress as BookImportProgress
}

/** 失败重试 */
export async function retryBookImport(
  teacherId: string,
  taskId: string,
): Promise<{ taskId: string }> {
  const res = await fetch(buildTeacherRootApiUrl('teacher/book/docx-import/retry'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ teacherId, taskId }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.success) {
    throw new Error(data?.message || data?.error || `重试失败（HTTP ${res.status}）`)
  }
  return { taskId }
}
