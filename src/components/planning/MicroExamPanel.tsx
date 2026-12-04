/**
 * 靶向巩固微卷（规划 → 练习主干）
 *
 * 从规划报告的每个薄弱知识点一键生成 10 道针对性真题：
 *  1. 调题库组卷引擎 buildExam（knowledgeCoverage 指定知识点）
 *  2. 所有题干/选项/答案/解析统一走 MathRenderer，杜绝 LaTeX 裸奔
 *  3. 支持在线作答并即时核对，也支持导出 Word 打印
 */
import { useEffect, useMemo, useState } from 'react'
import MathRenderer from '../common/MathRenderer'
import { buildExam } from '../../lib/teacherApi'
import { exportExamToDocx } from '../../lib/examExport'
import type { BuiltExam, BankQuestion } from '../../types/teacher'
import { useAuth } from '../../context/AuthContext'

interface Props {
  knowledgePoint: string
  subject?: string
  grade?: string
  onClose: () => void
}

export default function MicroExamPanel({ knowledgePoint, subject = '数学', grade = '高三', onClose }: Props) {
  const { profile } = useAuth()
  const [exam, setExam] = useState<BuiltExam | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const [exporting, setExporting] = useState(false)

  const questions = useMemo(
    () => (exam?.sections ?? []).flatMap((s) => s.questions),
    [exam],
  )

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setLoading(true)
      setError('')
      setExam(null)
      setAnswers({})
      setSubmitted(false)
      try {
        const result = await buildExam(String(profile?.id || ''), {
          title: `${knowledgePoint} · 靶向巩固微卷`,
          subject,
          grade,
          knowledgeCoverage: knowledgePoint,
          intentFilter: '',
          typeDistribution: [
            { question_type: '选择题', count: 6, scorePerQuestion: 5 },
            { question_type: '填空题', count: 4, scorePerQuestion: 5 },
          ],
        })
        if (!cancelled) setExam(result)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '微卷生成失败，请稍后重试')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [knowledgePoint, subject, grade, profile?.id])

  const handleExport = async () => {
    if (!exam) return
    setExporting(true)
    try {
      await exportExamToDocx({
        title: exam.title,
        meta: { subject: exam.subject, grade: exam.grade, totalScore: exam.totalScore },
        sections: exam.sections.map((s) => ({
          question_type: s.question_type,
          questions: s.questions.map((q) => ({
            content: q.content,
            answer: q.answer,
            analysis: q.analysis,
            options: q.options,
            knowledge_point: q.knowledge_point,
            score: q.score,
          })),
        })),
      }, `${knowledgePoint}_巩固微卷.docx`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[88vh] w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E5E6EB] px-6 py-4">
          <div>
            <h3 className="text-lg font-semibold text-[#1D2129]">靶向巩固微卷 · {knowledgePoint}</h3>
            <p className="mt-0.5 text-xs text-[#86909C]">10 道针对性真题 · 每次生成消耗 5 积分 · 可在线作答或下载 Word</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-[#4E5969] hover:bg-[#F2F3F5]">关闭</button>
        </div>

        <div className="max-h-[74vh] overflow-y-auto px-6 py-5">
          {loading && (
            <div className="py-16 text-center">
              <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-blue-200 border-t-blue-600" />
              <p className="mt-4 text-sm text-[#4E5969]">正在从题库抽取「{knowledgePoint}」真题…</p>
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
          )}
          {exam && questions.length === 0 && (
            <p className="py-12 text-center text-sm text-[#86909C]">题库暂无该知识点的真题，请换一个薄弱点试试</p>
          )}
          {exam && questions.length > 0 && (
            <>
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-blue-50 px-4 py-3">
                <span className="text-sm text-[#165DFF]">共 {questions.length} 题 · 建议用时 25 分钟</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSubmitted((v) => !v)}
                    className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500"
                  >
                    {submitted ? '隐藏答案与解析' : '提交并核对答案'}
                  </button>
                  <button
                    type="button"
                    onClick={handleExport}
                    disabled={exporting}
                    className="rounded-lg border border-blue-500/40 px-4 py-1.5 text-sm text-[#165DFF] hover:bg-white disabled:opacity-60"
                  >
                    {exporting ? '导出中…' : '下载 Word'}
                  </button>
                </div>
              </div>

              <div className="space-y-5">
                {questions.map((q: BankQuestion, i: number) => {
                  const key = String(q.id || `${i}`)
                  return (
                    <div key={key} className="rounded-xl border border-[#E5E6EB] p-4">
                      <div className="flex items-start gap-2">
                        <span className="shrink-0 font-semibold text-[#165DFF]">{i + 1}.</span>
                        <div className="min-w-0 flex-1">
                          <MathRenderer text={q.content || ''} displayMode={false} className="inline" />
                          {Array.isArray(q.options) && q.options.length > 0 && (
                            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                              {q.options.map((opt, oi) => (
                                <div key={oi} className="text-sm text-[#4E5969]">
                                  <MathRenderer text={String(opt || '')} displayMode={false} className="inline" />
                                </div>
                              ))}
                            </div>
                          )}
                          <input
                            type="text"
                            value={answers[key] || ''}
                            onChange={(e) => setAnswers((prev) => ({ ...prev, [key]: e.target.value }))}
                            placeholder="在此作答"
                            className="mt-3 w-full rounded-lg border border-[#E5E6EB] px-3 py-2 text-sm outline-none focus:border-blue-500"
                          />
                          {submitted && (
                            <div className="mt-3 rounded-lg bg-blue-50 p-3 text-sm">
                              <div>
                                <span className="font-medium text-[#165DFF]">参考答案：</span>
                                <MathRenderer text={String(q.answer || '')} displayMode={false} className="inline" />
                              </div>
                              {q.analysis && (
                                <div className="mt-2 text-[#4E5969]">
                                  <span className="font-medium">解析：</span>
                                  <MathRenderer text={String(q.analysis)} displayMode={false} className="inline" />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
