/**
 * 教师端「教辅书工坊」API 封装
 * 后端：teacher-api/api/teacherApiHandler.js 的 textbook/* 分支
 */
import { postApiJson } from './postApiJson'
import { getTeacherApiBase } from './apiBase'

// ───────────── 类型 ─────────────

export interface TextbookQuestion {
  id: string
  stem: string
  qtype: 'single' | 'multiple' | 'blank' | 'solution' | string
  options?: Array<{ key: string; text: string }>
  answer: string
  analysis?: string
  knowledgePoints?: string[]
  tags?: string[]
  difficulty?: number
  missingAnswer?: boolean
  needsReview?: boolean
}

export interface TextbookBlock {
  id: string
  type: 'knowledge' | 'example' | 'summary' | string
  markdown?: string
  title?: string
  question?: TextbookQuestion
}

export interface TextbookTopic {
  id: string
  title: string
  children?: TextbookTopic[]
  blocks: TextbookBlock[]
}

export interface TextbookSection {
  id: string
  title: string
  topics: TextbookTopic[]
}

export interface TextbookChapter {
  id: string
  title: string
  summary?: string
  sections: TextbookSection[]
}

export interface TextbookDoc {
  schemaVersion?: string
  meta: {
    title: string
    grade?: string
    subject?: string
    level?: string
    teacherId?: string
    cover?: { subtitle?: string; teacherName?: string }
    [key: string]: unknown
  }
  preface?: string
  chapters: TextbookChapter[]
  exercises: TextbookQuestion[]
  answerKey?: unknown[]
}

export interface ReviewItem {
  id: string
  stem: string
  answer: string
  qtype: string
  source: 'example' | 'exercise' | string
  location: string
  reason: string
}

export interface GenerateResult {
  taskId: string
  title: string
  chapters: number
  examples: number
  exercises: number
  reviewItems: ReviewItem[]
  debug?: Record<string, unknown>
}

export type TextbookStatus =
  | 'pending'
  | 'processing'
  | 'success'
  | 'failed'
  | 'expired'

export interface TextbookStatusResponse {
  success: boolean
  taskId: string
  status: TextbookStatus
  stage: string
  progress: number
  message: string
  result?: GenerateResult
  doc?: TextbookDoc
  markdown?: string
  error?: string
}

// ───────────── API ─────────────

/** 提交生成任务（Word / Markdown） */
export async function generateTextbook(params: {
  teacherId: string
  fileName: string
  sourceType: 'md' | 'docx'
  fileBase64?: string
  content?: string
  withExerciseAnswers?: boolean
}): Promise<{ taskId: string; pollIntervalMs: number }> {
  const r = await postApiJson<{
    success: boolean
    taskId: string
    status: string
    pollIntervalMs?: number
    message?: string
  }>('/api/teacher/textbook/generate', params, '教辅书生成', { timeoutMs: 120_000 })

  if (r.kind === 'success' && r.data.success && r.data.taskId) {
    return { taskId: r.data.taskId, pollIntervalMs: r.data.pollIntervalMs || 2500 }
  }
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '提交生成任务失败'))
}

/** 轮询任务状态 */
export async function fetchTextbookStatus(taskId: string): Promise<TextbookStatusResponse> {
  const r = await postApiJson<TextbookStatusResponse>(
    `/api/teacher/textbook/status?taskId=${encodeURIComponent(taskId)}`,
    null,
    '生成进度',
    { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success') return r.data
  return {
    success: false,
    taskId,
    status: 'failed',
    stage: 'failed',
    progress: 0,
    message: r.reason,
    error: r.reason,
  }
}

/** 获取完整 TextbookDoc（预览/核对用） */
export async function fetchTextbookDoc(taskId: string): Promise<{
  doc: TextbookDoc
  markdown: string
  title: string
} | null> {
  const r = await postApiJson<{
    success: boolean
    doc: TextbookDoc
    markdown: string
    title: string
  }>(`/api/teacher/textbook/doc?taskId=${encodeURIComponent(taskId)}`, null, '书稿内容', {
    method: 'GET',
    timeoutMs: 30_000,
  })
  if (r.kind === 'success' && r.data.success) return r.data
  return null
}

/** 人工核对后写回答案/解析 */
export async function saveTextbookAnswer(params: {
  taskId: string
  questionId: string
  answer: string
  analysis?: string
}): Promise<TextbookDoc | null> {
  const r = await postApiJson<{ success: boolean; doc: TextbookDoc; message?: string }>(
    '/api/teacher/textbook/answer',
    params,
    '保存答案',
    { timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data.doc
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '保存答案失败'))
}

/** 让 AI 推导缺失答案（仅返回候选，不自动写库） */
export async function deriveTextbookAnswer(params: {
  taskId: string
  questionId: string
}): Promise<{ answer: string; analysis: string; provider: string }> {
  const r = await postApiJson<{
    success: boolean
    answer: string
    analysis: string
    provider: string
    message?: string
  }>('/api/teacher/textbook/derive-answer', params, 'AI 推导答案', { timeoutMs: 90_000 })
  if (r.kind === 'success' && r.data.success) {
    return { answer: r.data.answer, analysis: r.data.analysis, provider: r.data.provider }
  }
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || 'AI 推导失败'))
}

/**
 * 下载生成的 Word（不走 postApiJson，直接 fetch blob）
 * 用 POST 而非 GET，避免 taskId 出现在 URL 日志里；后端同样支持 query。
 */
export async function downloadTextbookDocx(taskId: string, title: string): Promise<void> {
  const base = getTeacherApiBase()
  const url = `${base}/api/teacher/textbook/download?taskId=${encodeURIComponent(taskId)}`
  const resp = await fetch(url, { method: 'GET', credentials: 'omit' })
  if (!resp.ok) {
    let msg = `下载失败 (${resp.status})`
    try {
      const j = await resp.json()
      msg = j.message || msg
    } catch { /* 非 JSON 响应 */ }
    throw new Error(msg)
  }
  const blob = await resp.blob()
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = `${(title || '教辅讲义').replace(/[\\/:*?"<>|]/g, '_')}.docx`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

/** 发布结果 */
export interface PublishTextbookResult {
  shareCode: string
  sharePath: string
  publishedAt: string
  title: string
  classId?: string
  classCreated?: number
}

/**
 * 发布讲义：classId 非空=班级定向分发（全班物化领取行），空=公开分享码。
 * 后端有「待核对题清零」门槛，未补齐答案时会返回 409。
 */
export async function publishTextbook(params: {
  teacherId: string
  taskId: string
  className?: string
  classId?: string
}): Promise<PublishTextbookResult> {
  const r = await postApiJson<{ success: boolean } & PublishTextbookResult & { message?: string }>(
    '/api/teacher/textbook/publish',
    params,
    '发布班级讲义',
    { timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data
  const msg = r.kind === 'fallback' ? r.reason : (r.data.message || '发布失败')
  throw new Error(msg)
}
