export interface SubjectScoreInput {
  score: number
  avg: number
  max: number
}

export type LossReason =
  | '计算错误'
  | '概念不清'
  | '审题失误'
  | '时间不够'
  | '粗心大意'

export interface ExamReviewFormData {
  examName: string
  examDate: string
  scores: Record<string, SubjectScoreInput>
  lossReasons: LossReason[]
}

export interface SubjectAnalysis {
  subject: string
  score: number
  avg: number
  max: number
  deviationRate: number
  deviationPercent: number
  highPriority: boolean
}

export interface TrendItem {
  subject: string
  previousScore: number | null
  delta: number | null
}

export interface PracticeTip {
  subject: string
  knowledgePoint: string
}

export interface MathDifficultyBenchmarkItem {
  level: string
  avgPct: number
  avgScore: number
  expected: number
}

export interface MathTopicBenchmarkItem {
  id: string
  name: string
  avgScore: number
  avgPct: number
}

export interface MathBenchmarkSummary {
  score: number
  max: number
  rate: number
  difficultyBenchmark: MathDifficultyBenchmarkItem[]
  topicBenchmark: MathTopicBenchmarkItem[]
  typeBenchmark: Record<string, { avgScore: number }>
  paperStructure: Record<string, Record<string, string>>
}

export interface ExamReviewReport {
  recordId: string | null
  examName: string
  examDate: string
  analysis: SubjectAnalysis[]
  trend: TrendItem[] | null
  practiceTips: PracticeTip[]
  highPrioritySubjects: string[]
  diagnosis: string
  actionPlan: string
  previousExam: { examName: string; examDate: string } | null
  /** 高考对标：数学（2021—2026 全国Ⅰ卷实测基准） */
  mathBenchmark?: MathBenchmarkSummary | null
  /** 数学高考对标分析（AI 生成，按基础/中档/压轴 + 专题结构） */
  mathGaokaoAnalysis?: string
  /** 数学专项训练计划 */
  mathActionPlan?: string
}

export interface ExamReviewHistoryItem {
  id: string
  exam_name: string
  exam_date: string
  scores_json: Record<string, unknown>
  ai_report: string | null
  action_plan: string | null
  created_at: string
}
