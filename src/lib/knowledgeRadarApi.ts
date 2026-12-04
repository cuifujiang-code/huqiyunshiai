/**
 * 知识掌握雷达 API 封装
 * 数据源：后端聚合学生错题本 → 6 大知识板块掌握度
 */
import { postApiJson } from './postApiJson'

export interface RadarDimension {
  label: string
  /** 掌握度 0-100 */
  score: number
  wrongCount: number
  avgLostRate: number | null
}

export interface KnowledgeRadarResponse {
  success: boolean
  message?: string
  subject?: string
  totalMistakes: number
  dimensions: RadarDimension[]
}

export async function fetchKnowledgeRadar(
  userId: string,
  subject?: string,
): Promise<KnowledgeRadarResponse> {
  const params = new URLSearchParams({ userId })
  if (subject) params.set('subject', subject)
  const r = await postApiJson<KnowledgeRadarResponse>(
    `/api/student/knowledge-radar?${params.toString()}`,
    null,
    '知识雷达',
    { method: 'GET', timeoutMs: 20_000 },
  )
  if (r.kind === 'success') return r.data
  return { success: false, message: r.reason, totalMistakes: 0, dimensions: [] }
}
