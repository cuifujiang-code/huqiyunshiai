import { postApiJson } from './postApiJson'

/**
 * 试卷分析「异步任务」前端封装
 * 提交后立即拿到 taskId，再用 pollStatus 每 3 秒查进度，替代原来 600s 死等。
 */

export type AnalysisStage = 'queued' | 'ocr' | 'grading' | 'report' | 'done'
export type AnalysisTaskStatus = 'pending' | 'processing' | 'success' | 'failed'

export interface SubmitResponse {
  success: boolean
  taskId: string
  status: AnalysisTaskStatus
  message?: string
  pollIntervalMs?: number
}

export interface AnalysisStatus {
  success: boolean
  taskId: string
  status: AnalysisTaskStatus
  stage: AnalysisStage
  progress: number
  message: string
  paperCount?: number
  /** 仅 success 时返回 */
  result?: unknown
  /** 仅 failed 时返回 */
  error?: string
}

/** 提交试卷，立即返回 taskId（不等待 AI 分析） */
export async function submitPaperAnalysis(body: {
  userId: string
  subject: string
  grade: string
  papers: unknown[]
}): Promise<{ ok: true; taskId: string; pollIntervalMs: number } | { ok: false; message: string }> {
  const res = await postApiJson<SubmitResponse>(
    '/api/student/paper-analysis/submit',
    body,
    'paper-analysis-submit',
    { timeoutMs: 30_000 },
  )
  if (res.kind === 'fallback') return { ok: false, message: res.reason }
  if (!res.data?.success || !res.data?.taskId) {
    return { ok: false, message: res.data?.message || '提交分析任务失败' }
  }
  return {
    ok: true,
    taskId: res.data.taskId,
    pollIntervalMs: res.data.pollIntervalMs || 3000,
  }
}

/** 主脑视觉复核：轮询状态并拉取修正后的 rows */
export interface BrainReviewStatus {
  success: boolean
  reviewId: string
  status: 'none' | 'pending' | 'reviewing' | 'done'
  done: number
  total: number
  correctedCount: number
  rows: Array<{
    qno?: number | string
    no?: number | string
    needConfirm?: boolean
    studentAnswer?: string
    correct?: boolean
    score?: number
    brainReview?: { evidence?: string; reason?: string; reviewedBy?: string; reviewedAt?: string }
  }>
}

export async function pollBrainReview(reviewId: string): Promise<BrainReviewStatus | null> {
  try {
    const res = await postApiJson<BrainReviewStatus>(
      `/api/student/brain-vision/status?reviewId=${encodeURIComponent(reviewId)}`,
      null,
      'brain-vision-status',
      { method: 'GET', timeoutMs: 15_000 },
    )
    if (res.kind === 'fallback') return null
    return res.data || null
  } catch {
    return null
  }
}

/** 查询任务进度/结果 */
export async function pollPaperAnalysisStatus(
  taskId: string,
): Promise<{ ok: true; status: AnalysisStatus } | { ok: false; message: string; expired?: boolean }> {
  const res = await postApiJson<AnalysisStatus>(
    `/api/student/paper-analysis/status?taskId=${encodeURIComponent(taskId)}`,
    null,
    'paper-analysis-status',
    { method: 'GET', timeoutMs: 15_000 },
  )
  if (res.kind === 'fallback') {
    return { ok: false, message: res.reason, expired: res.status === 404 }
  }
  return { ok: true, status: res.data }
}
