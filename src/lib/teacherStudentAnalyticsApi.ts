/**
 * 教师端「学生学情监控」API 封装
 * 数据源：后端聚合 student_mistake_book
 */
import { postApiJson } from './postApiJson'

export interface RadarDimension {
  label: string
  score: number
  wrongCount: number
  avgLostRate: number | null
}

export interface KpRankItem {
  knowledge_point: string
  wrongCount: number
  studentCount: number
  avgLostRate: number | null
}

export interface StudentStat {
  userId: string
  displayName: string
  mistakeCount: number
  masteredCount: number
  avgMastery: number
  radar: RadarDimension[]
}

export interface AssignmentCompletion {
  taskId: string
  title: string
  assignedCount: number
  submittedCount: number
  notSubmittedCount: number
  notSubmittedNames: string[]
  accuracy: number | null
}

export interface StudentAnalytics {
  success: boolean
  message?: string
  scope: string
  classId?: string
  totalStudents: number
  totalMistakes: number
  classRadar: RadarDimension[]
  topKnowledgePoints: KpRankItem[]
  students: StudentStat[]
  assignmentCompletion?: AssignmentCompletion[]
}

export async function fetchStudentAnalytics(subject?: string, classId?: string): Promise<StudentAnalytics> {
  const params = [
    subject ? `subject=${encodeURIComponent(subject)}` : '',
    classId ? `classId=${encodeURIComponent(classId)}` : '',
  ].filter(Boolean).join('&')
  const query = params ? `?${params}` : ''
  const r = await postApiJson<StudentAnalytics>(
    `/api/teacher/student-analytics${query}`,
    null,
    '学生学情',
    { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success') return r.data
  return {
    success: false,
    message: r.reason,
    scope: classId ? 'class' : 'all',
    classId,
    totalStudents: 0,
    totalMistakes: 0,
    classRadar: [],
    topKnowledgePoints: [],
    students: [],
    assignmentCompletion: [],
  }
}
