/**
 * 学生错题本 API 封装
 * 数据源：试卷批改诊断后由后端自动归集的错题（student_mistake_book 表）
 */
import { postApiJson } from './postApiJson'

export const MISTAKE_BOOK_API = '/api/student/mistake-book'

/** 单条错题（与后端 student_mistake_book 表字段对应） */
export interface MistakeItem {
  id: string
  user_id: string
  exam_name: string
  exam_date: string
  subject: string
  grade: string
  question_no: string
  question_type: string
  stem: string
  stem_image_url: string | null
  standard_answer: string
  student_answer: string
  error_type: string
  error_type_name: string
  error_reason: string
  knowledge_point: string
  topic: string
  full_score: number
  score: number
  lost_score: number
  /** 掌握时间（非空 = 已通过变式练习掌握） */
  mastered_at?: string | null
  /** 最近一次变式练习时间 */
  variant_practiced_at?: string | null
  /** 最近一次变式练习是否答对 */
  variant_correct?: boolean | null
  created_at: string
  updated_at: string
}

/** 变式题（“举一反三”即时练习，不落库） */
export interface MistakeVariant {
  questionType: string
  stem: string
  options: string[]
  answer: string
  analysis: string
  knowledgePoint: string
  objective: boolean
}

export interface MistakeBookResponse {
  success: boolean
  message?: string
  items: MistakeItem[]
  total?: number
}

/**
 * 拉取学生错题列表。
 * @param userId 学生 user_id
 * @param opts.subject 学科筛选（可选）
 * @param opts.knowledgePoint 知识点筛选（可选）
 */
export async function fetchMistakeBook(
  userId: string,
  opts: { subject?: string; knowledgePoint?: string; limit?: number } = {},
): Promise<MistakeBookResponse> {
  const params = new URLSearchParams({ userId })
  if (opts.subject) params.set('subject', opts.subject)
  if (opts.knowledgePoint) params.set('knowledgePoint', opts.knowledgePoint)
  if (opts.limit) params.set('limit', String(opts.limit))

  const url = `${MISTAKE_BOOK_API}?${params.toString()}`
  const r = await postApiJson<MistakeBookResponse>(url, null, '错题本', {
    method: 'GET',
    timeoutMs: 15_000,
  })

  if (r.kind === 'success') return r.data
  return { success: false, message: r.reason, items: [] }
}

/** 举一反三：基于错题生成一道同知识点变式题 */
export async function fetchMistakeVariant(
  userId: string,
  id: string,
): Promise<{ ok: true; variant: MistakeVariant } | { ok: false; message: string }> {
  const r = await postApiJson<{ success: boolean; variant?: MistakeVariant; message?: string }>(
    `${MISTAKE_BOOK_API}/${encodeURIComponent(id)}/variant`,
    { userId },
    '变式题',
    { timeoutMs: 60_000 },
  )
  if (r.kind === 'fallback') return { ok: false, message: r.reason }
  if (!r.data?.success || !r.data?.variant) {
    return { ok: false, message: r.data?.message || '生成变式题失败' }
  }
  return { ok: true, variant: r.data.variant }
}

/** 同知识点 3 题即时练（题库优先，AI 兜底） */
export interface PracticeQuestion {
  id: string
  stem: string
  options: string[]
  answer: string
  analysis: string
  knowledgePoint: string
  source: string
}

export async function fetchPracticeSet(
  userId: string,
  id: string,
): Promise<{ ok: true; questions: PracticeQuestion[]; knowledgePoint: string } | { ok: false; message: string }> {
  const r = await postApiJson<{ success: boolean; questions?: PracticeQuestion[]; knowledgePoint?: string; message?: string }>(
    `${MISTAKE_BOOK_API}/${encodeURIComponent(id)}/practice-set`,
    { userId },
    '同知识点练习',
    { timeoutMs: 90_000 },
  )
  if (r.kind === 'fallback') return { ok: false, message: r.reason }
  if (!r.data?.success || !r.data?.questions?.length) {
    return { ok: false, message: r.data?.message || '暂时没有可用的练习题' }
  }
  return { ok: true, questions: r.data.questions, knowledgePoint: r.data.knowledgePoint || '未标注' }
}

/** 标记错题已掌握（correct=false 时仅记录练习痕迹） */
export async function markMistakeMastered(
  userId: string,
  id: string,
  correct: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const r = await postApiJson<{ success: boolean; message?: string }>(
    `${MISTAKE_BOOK_API}/${encodeURIComponent(id)}/mastered`,
    { userId, correct },
    '标记掌握',
    { timeoutMs: 15_000 },
  )
  if (r.kind === 'fallback') return { ok: false, message: r.reason }
  return { ok: !!r.data?.success, message: r.data?.message }
}
