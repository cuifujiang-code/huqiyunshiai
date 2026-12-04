import type { DiagnosisFormData, DiagnosisReport, DiagnosisResponse } from '../types/diagnosis'
import { buildLocalDiagnosisReport } from '../data/mockDiagnosisReport'
import { postApiJson } from './postApiJson'

export const DIAGNOSIS_SUBMIT_PATH = '/api/diagnosis/submit'
export const DIAGNOSIS_RUN_OCR_PATH = '/api/diagnosis/run-ocr'
export const DIAGNOSIS_RUN_ANALYSIS_PATH = '/api/diagnosis/run-analysis'
export const DIAGNOSIS_RUN_ASYNC_PATH = '/api/diagnosis/run-async'
export const DIAGNOSIS_STATUS_PATH = '/api/diagnosis/status'

/** @deprecated 同步诊断 API */
export const DIAGNOSIS_API_PATH = '/api/diagnosis/generate'

const MOCK_FALLBACK_MESSAGE = 'AI服务暂不可用，已展示示例诊断报告'
const API_TIMEOUT_MS = 10_000

function formatErrorDetail(errorDetail: unknown): string {
  if (!errorDetail) return ''
  if (typeof errorDetail === 'string') return errorDetail
  if (typeof errorDetail === 'object' && errorDetail !== null) {
    const obj = errorDetail as { message?: string; statusCode?: number; responseBody?: string; code?: string }
    const parts = [
      obj.message,
      obj.code ? `code=${obj.code}` : '',
      obj.statusCode ? `HTTP ${obj.statusCode}` : '',
      obj.responseBody?.slice(0, 120),
    ].filter(Boolean)
    return parts.join(' | ')
  }
  return String(errorDetail).slice(0, 200)
}

function mapSuccessResponse(data: {
  message?: string
  report?: DiagnosisReport
  isMockFallback?: boolean
  errorDetail?: unknown
}): DiagnosisResponse {
  if (data.report) {
    const isMock = data.isMockFallback ?? (data.report as { source?: string }).source === 'mock'
    const errorHint = isMock ? formatErrorDetail(data.errorDetail) : ''
    return {
      success: true,
      message: isMock
        ? errorHint
          ? `${MOCK_FALLBACK_MESSAGE}（原因：${errorHint}）`
          : MOCK_FALLBACK_MESSAGE
        : (data.message ?? '诊断报告生成成功'),
      report: data.report,
      isMockFallback: isMock,
      errorDetail: data.errorDetail,
      debugSource: isMock ? 'server-mock' : 'server-ai',
    }
  }
  return { success: false, message: data.message || '未返回诊断报告' }
}

export interface SubmitDiagnosisInput {
  userId?: string
  examType: string
  subject: string
  score: number
  fullScore: number
  gradeRank?: number
  confusion: string
  examFileBase64: string
  examFileName: string
  answerImages: { name: string; base64: string; mimeType: string }[]
}

export type SubmitDiagnosisPayload = SubmitDiagnosisInput

export interface DiagnosisTaskSubmitResponse {
  success: boolean
  taskId?: string
  status?: 'processing'
  message?: string
}

export interface DiagnosisRunOcrResponse {
  success: boolean
  taskId?: string
  status?: string
  message?: string
}

export interface DiagnosisRunAnalysisResponse {
  success: boolean
  taskId?: string
  status?: string
  message?: string
  report?: DiagnosisReport
  isMockFallback?: boolean
  errorDetail?: unknown
}

export interface DiagnosisStageInfo {
  /** queued | ocr | analysis | done | failed */
  stage: string
  progress: number
  message: string
}

export interface FetchDiagnosisOptions {
  onProgress?: (message: string) => void
  /** 异步任务模式下回调阶段与百分比，驱动进度条 */
  onStage?: (info: DiagnosisStageInfo) => void
}

export interface DiagnosisStatusResponse {
  success: boolean
  taskId?: string
  status: 'pending' | 'processing' | 'success' | 'failed' | 'expired' | string
  stage?: string
  progress?: number
  message?: string
  report?: DiagnosisReport
  error?: string
}

const ASYNC_POLL_TIMEOUT_MS = 15_000
const ASYNC_MAX_WAIT_MS = 10 * 60 * 1000 // 最长等 10 分钟（比 AI 实际耗时留足余量）

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

/** 启动异步分析：立即返回，AI 在后台跑 */
export async function runDiagnosisAsync(
  taskId: string,
): Promise<{ ok: boolean; notSupported?: boolean; pollIntervalMs?: number; message?: string }> {
  const result = await postApiJson<{ success: boolean; message?: string; pollIntervalMs?: number }>(
    DIAGNOSIS_RUN_ASYNC_PATH,
    { taskId },
    '异步诊断',
    { timeoutMs: 20_000 },
  )
  if (result.kind === 'success') {
    return { ok: true, pollIntervalMs: result.data?.pollIntervalMs || 3000 }
  }
  // 404 = 后端尚未部署异步路由 → 调用方降级为三步串行
  return { ok: false, notSupported: result.status === 404, message: result.reason }
}

/** 轮询任务状态 */
export async function pollDiagnosisStatus(taskId: string): Promise<DiagnosisStatusResponse> {
  const url = `${DIAGNOSIS_STATUS_PATH}?taskId=${encodeURIComponent(taskId)}`
  const result = await postApiJson<DiagnosisStatusResponse>(url, null, '诊断进度', {
    method: 'GET',
    timeoutMs: ASYNC_POLL_TIMEOUT_MS,
  })
  if (result.kind === 'success') return result.data
  return {
    success: false,
    status: result.status === 404 ? 'expired' : 'processing',
    message: result.reason,
  }
}

export async function submitDiagnosisTask(
  input: SubmitDiagnosisInput,
): Promise<DiagnosisTaskSubmitResponse> {
  const result = await postApiJson<DiagnosisTaskSubmitResponse>(
    DIAGNOSIS_SUBMIT_PATH,
    input,
    '诊断提交',
    { timeoutMs: API_TIMEOUT_MS },
  )

  if (result.kind === 'success') {
    return result.data
  }

  return {
    success: false,
    message: result.reason.includes('超时')
      ? '提交超时（超过10秒），请压缩图片后重试'
      : `提交失败（${result.reason}）`,
  }
}

export async function runDiagnosisOcr(taskId: string): Promise<DiagnosisRunOcrResponse> {
  const url = `${DIAGNOSIS_RUN_OCR_PATH}?taskId=${encodeURIComponent(taskId)}`
  const result = await postApiJson<DiagnosisRunOcrResponse>(url, null, 'OCR识别', {
    method: 'GET',
    timeoutMs: API_TIMEOUT_MS,
  })

  if (result.kind === 'success') {
    return result.data
  }

  return {
    success: false,
    message: result.reason.includes('超时')
      ? 'OCR 识别超时（超过10秒），请压缩图片或减少张数后重试'
      : `OCR 识别失败（${result.reason}）`,
  }
}

export async function runDiagnosisAnalysis(taskId: string): Promise<DiagnosisResponse> {
  const url = `${DIAGNOSIS_RUN_ANALYSIS_PATH}?taskId=${encodeURIComponent(taskId)}`
  const result = await postApiJson<DiagnosisRunAnalysisResponse>(url, null, 'AI分析', {
    method: 'GET',
    timeoutMs: API_TIMEOUT_MS,
  })

  if (result.kind === 'success') {
    const data = result.data
    if (data.success && data.report) {
      return mapSuccessResponse(data)
    }
    return {
      success: false,
      message: data.message || 'AI 分析失败',
      isMockFallback: false,
      errorDetail: data.errorDetail,
    }
  }

  return {
    success: false,
    message: result.reason.includes('超时')
      ? 'AI 分析超时（超过10秒），请稍后重试'
      : `AI 分析失败（${result.reason}）`,
    isMockFallback: false,
  }
}

/**
 * 诊断主流程：submit → 异步分析（轮询进度）
 * 若后端尚未部署 /run-async（旧版），自动降级为原三步串行（submit → run-ocr → run-analysis），
 * 保证前后端版本不一致时前端不白屏。
 */
export async function runSequentialDiagnosis(
  input: SubmitDiagnosisInput,
  options?: FetchDiagnosisOptions,
): Promise<DiagnosisResponse> {
  options?.onProgress?.('正在提交诊断任务...')

  const submit = await submitDiagnosisTask(input)
  if (!submit.success || !submit.taskId) {
    return {
      success: false,
      message: submit.message || '提交诊断任务失败',
      isMockFallback: false,
    }
  }

  const taskId = submit.taskId

  // 1) 优先异步：立即返回，后台跑 AI，前端轮询
  const started = await runDiagnosisAsync(taskId)

  if (started.notSupported) {
    // 旧后端降级：三步串行
    options?.onProgress?.('正在识别答题卡...')
    options?.onStage?.({ stage: 'ocr', progress: 15, message: '正在识别答题卡...' })
    const ocr = await runDiagnosisOcr(taskId)
    if (!ocr.success) {
      return { success: false, message: ocr.message || 'OCR 识别失败', isMockFallback: false }
    }
    options?.onProgress?.('答题卡识别完成，正在进行AI分析...')
    options?.onStage?.({ stage: 'analysis', progress: 55, message: 'AI 正在逐题对比诊断...' })
    return runDiagnosisAnalysis(taskId)
  }

  if (!started.ok) {
    return { success: false, message: started.message || '启动分析失败', isMockFallback: false }
  }

  // 2) 轮询进度直到终态
  const pollMs = started.pollIntervalMs || 3000
  const startedAt = Date.now()
  options?.onStage?.({ stage: 'queued', progress: 3, message: '任务已提交，正在排队…' })

  while (Date.now() - startedAt < ASYNC_MAX_WAIT_MS) {
    await sleep(pollMs)
    const s = await pollDiagnosisStatus(taskId)

    if (s.status === 'expired') {
      return { success: false, message: s.message || '任务已过期，请重新提交', isMockFallback: false }
    }
    if (s.stage || typeof s.progress === 'number') {
      options?.onStage?.({
        stage: s.stage || 'processing',
        progress: typeof s.progress === 'number' ? s.progress : 50,
        message: s.message || '正在分析…',
      })
    }
    if (s.message) options?.onProgress?.(s.message)

    if (s.status === 'success') {
      if (s.report) return mapSuccessResponse({ report: s.report, message: s.message })
      return { success: false, message: '分析完成但未返回报告', isMockFallback: false }
    }
    if (s.status === 'failed') {
      return { success: false, message: s.error || s.message || '诊断失败', isMockFallback: false }
    }
  }

  return {
    success: false,
    message: '分析超时（超过 10 分钟），请稍后在历史记录中查看或重试',
    isMockFallback: false,
  }
}

export function buildFallbackDiagnosisResponse(form: DiagnosisFormData, reason: string): DiagnosisResponse {
  return {
    success: true,
    message: `${MOCK_FALLBACK_MESSAGE}（原因：${reason}）`,
    isMockFallback: true,
    debugSource: 'client-mock',
    report: buildLocalDiagnosisReport(form),
  }
}
