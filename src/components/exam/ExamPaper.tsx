import { useMemo, useState } from 'react'
import type { ExamPaper as ExamPaperType, ExamQuestion, QuestionType } from '../../types/exam'
import { QUESTION_TYPE_ORDER } from '../../types/exam'
import MathRenderer from '../common/MathRenderer'

interface ExamPaperProps {
  exam: ExamPaperType
  paperRef?: React.RefObject<HTMLDivElement | null>
  showActions?: boolean
  onExportPdf?: () => void
  onSave?: () => void
  exporting?: boolean
  saving?: boolean
  saved?: boolean
}

const SECTION_TYPE_LABELS: Record<string, string> = {
  选择题: '选择题',
  填空题: '填空题',
  计算题: '计算题',
  简答题: '简答题',
  实验题: '实验探究题',
}

const SECTION_NUMERALS = ['一', '二', '三', '四', '五', '六']

function groupQuestions(questions: ExamQuestion[]) {
  const groups = new Map<QuestionType, ExamQuestion[]>()
  for (const q of questions) {
    const list = groups.get(q.type) ?? []
    list.push(q)
    groups.set(q.type, list)
  }
  return QUESTION_TYPE_ORDER.filter((t) => groups.has(t)).map((type) => ({
    type,
    questions: groups.get(type)!,
  }))
}

function QuestionItem({ question, index }: { question: ExamQuestion; index: number }) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="mb-5 border-b border-[#E5E6EB] pb-4 last:border-0">
      <div className="text-base leading-relaxed text-[#1D2129]">
        <span className="mr-1 font-medium">{index}.</span>
        <MathRenderer text={question.content || ''} displayMode={false} className="inline" />
        {question.score != null && (
          <span className="ml-2 text-sm text-[#86909C]">（{question.score}分）</span>
        )}
      </div>
      {question.options && question.options.length > 0 && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {question.options.map((opt, optIdx) => (
            <div key={`${opt}-${optIdx}`} className="text-sm text-[#1D2129]">
              <MathRenderer text={String(opt || '')} displayMode={false} className="inline" />
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="mt-3 text-sm font-medium text-blue-600 hover:text-blue-700"
      >
        {expanded ? '收起答案与解析 ▲' : '查看答案与解析 ▼'}
      </button>
      {expanded && (
        <div className="mt-2 rounded-lg bg-blue-50 p-3 text-sm text-[#1D2129]">
          <div>
            <span className="font-medium text-[#1D2129]">正确答案：</span>
            <MathRenderer text={String(question.answer || '')} displayMode={false} className="inline" />
          </div>
          <div className="mt-2 whitespace-pre-wrap">
            <span className="font-medium text-[#1D2129]">解析：</span>
            <MathRenderer text={String(question.analysis || '')} displayMode={false} className="inline" />
          </div>
          {question.knowledgeTags.length > 0 && (
            <p className="mt-2">
              <span className="font-medium text-[#1D2129]">知识点：</span>
              {question.knowledgeTags.join('、')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export default function ExamPaper({
  exam,
  paperRef,
  showActions = true,
  onExportPdf,
  onSave,
  exporting,
  saving,
  saved,
}: ExamPaperProps) {
  const sections = useMemo(() => groupQuestions(exam.questions), [exam.questions])
  let questionIndex = 0

  return (
    <div className="flex flex-col">
      <div
        ref={paperRef}
        className="rounded-xl bg-white p-6 text-[#1D2129] shadow-inner sm:p-8"
        id="exam-paper-content"
      >
        <h1 className="text-center text-xl font-bold sm:text-2xl">{exam.title}</h1>
        <div className="mt-4 flex flex-wrap justify-between gap-2 border-b border-[#E5E6EB] pb-4 text-sm text-[#4E5969]">
          <span>考试时间：{exam.duration} 分钟</span>
          <span>满分：{exam.totalScore} 分</span>
          <span>姓名：__________</span>
          <span>得分：__________</span>
        </div>

        {sections.map((section, sectionIdx) => {
          const typeLabel = SECTION_TYPE_LABELS[section.type] ?? section.type
          const sectionLabel = `${SECTION_NUMERALS[sectionIdx] ?? sectionIdx + 1}、${typeLabel}`

          return (
            <div key={section.type} className="mt-6">
              <h2 className="mb-4 text-base font-bold text-[#1D2129]">{sectionLabel}</h2>
              {section.questions.map((q) => {
                questionIndex += 1
                return <QuestionItem key={q.id} question={q} index={questionIndex} />
              })}
            </div>
          )
        })}
      </div>

      {showActions && (
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            onClick={onExportPdf}
            disabled={exporting}
            className="flex-1 rounded-xl border border-blue-500/40 bg-blue-500/10 px-4 py-2.5 text-sm font-medium text-[#165DFF] transition hover:bg-blue-500/20 disabled:opacity-60"
          >
            {exporting ? '正在导出...' : '导出为 PDF'}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={saving || saved}
            className="flex-1 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400 disabled:opacity-60"
          >
            {saved ? '已保存到我的题库' : saving ? '保存中...' : '保存到我的题库'}
          </button>
        </div>
      )}
    </div>
  )
}
