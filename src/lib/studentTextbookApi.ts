/** 学生端「我的讲义」API：领取 / 列表 / 详情 / 提交作答 */
import { postApiJson } from './postApiJson'

/** 讲义领取记录 */
export interface StudentAssignment {
  id: string
  task_id: string
  teacher_id: string
  student_id: string
  share_code: string
  class_name: string
  title: string
  subject: string
  grade: string
  status: string
  created_at: string
  class_id?: string
  submitted_at?: string
  correct_count?: number
  wrong_count?: number
  total_count?: number
  doc_status?: string
  doc_title?: string
}

/** 提交后每题判定结果 */
export interface ExerciseResult {
  questionId: string
  correct: boolean
  errorTypeName: string
  unverifiable: boolean
}

export interface SubmitResult {
  total: number
  correct: number
  wrong: number
  skipped: number
  mistakesSaved: number
  results: ExerciseResult[]
}

/** 凭分享码领取讲义 */
export async function claimTextbook(shareCode: string, studentId: string): Promise<{ taskId: string; title: string; alreadyClaimed: boolean }> {
  const r = await postApiJson<{ success: boolean; taskId?: string; title?: string; alreadyClaimed?: boolean; message?: string }>(
    '/api/student/textbook/claim',
    { shareCode, studentId },
    '领取讲义',
  )
  if (r.kind === 'success' && r.data.success) {
    return { taskId: r.data.taskId || '', title: r.data.title || '', alreadyClaimed: !!r.data.alreadyClaimed }
  }
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '领取失败'))
}

/** 我的讲义列表 */
export async function fetchMyTextbooks(studentId: string): Promise<StudentAssignment[]> {
  const r = await postApiJson<{ success: boolean; items?: StudentAssignment[]; message?: string }>(
    `/api/student/textbook/list?studentId=${encodeURIComponent(studentId)}`,
    null,
    '加载我的讲义',
    { method: 'GET', timeoutMs: 20_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data.items || []
  return []
}

/**
 * 讲义详情（含完整 TextbookDoc）。
 * 注意：后端详情接口返回 { success, taskId, title, doc, markdown, ... }，
 * 这里原样透传整个 data 对象，调用方从 .doc 取结构化内容。
 */
export async function fetchTextbookDetail(studentId: string, taskId: string): Promise<Record<string, unknown> | null> {
  const r = await postApiJson<{ success: boolean; doc?: unknown; message?: string } & Record<string, unknown>>(
    `/api/student/textbook/detail?studentId=${encodeURIComponent(studentId)}&taskId=${encodeURIComponent(taskId)}`,
    null,
    '加载讲义详情',
    { method: 'GET', timeoutMs: 20_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data
  return null
}

/** 提交练习作答（后端重新判题并归集错题） */
export async function submitTextbookAnswers(params: {
  studentId: string
  taskId: string
  assignmentTitle: string
  subject: string
  answers: Array<Record<string, unknown> & { questionId: string; studentAnswer: string }>
}): Promise<SubmitResult> {
  const r = await postApiJson<{ success: boolean } & SubmitResult & { message?: string }>(
    '/api/student/textbook/submit',
    params,
    '提交作答',
    { timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '提交失败'))
}
