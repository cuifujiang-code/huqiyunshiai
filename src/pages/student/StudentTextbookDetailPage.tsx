/**
 * 学生端讲义详情 + 在线练习：
 * 左/上部用 MarkdownContent + MathRenderer 渲染老师讲义正文（知识点 / 例题），
 * 下方把 TextbookDoc.exercises 渲染成做题卡片，提交后后端判题 + 错题归集。
 */
import { useEffect, useMemo, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import DashboardHeader from '../../components/layout/DashboardHeader'
import MathRenderer from '../../components/common/MathRenderer'
import MarkdownContent from '../../components/common/MarkdownContent'
import TextbookPracticeCard from '../../components/student/TextbookPracticeCard'
import { useAuth } from '../../context/AuthContext'
import {
  fetchTextbookDetail,
  submitTextbookAnswers,
  type SubmitResult,
} from '../../lib/studentTextbookApi'
import type { TextbookDoc, TextbookQuestion } from '../../lib/teacherTextbookApi'

export default function StudentTextbookDetailPage() {
  const { taskId = '' } = useParams()
  const navigate = useNavigate()
  const { profile } = useAuth()
  const studentId = profile?.id ?? ''

  const [loading, setLoading] = useState(true)
  const [title, setTitle] = useState('教辅讲义')
  const [doc, setDoc] = useState<TextbookDoc | null>(null)
  const [error, setError] = useState('')

  // 作答状态：questionId → 学生答案
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<SubmitResult | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!studentId || !taskId) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    fetchTextbookDetail(studentId, taskId)
      .then((d) => {
        if (cancelled) return
        if (!d) { setError('讲义不存在或尚未领取'); return }
        setDoc((d.doc as TextbookDoc) || null)
        setTitle(String(d.title || '教辅讲义'))
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '加载失败') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [studentId, taskId])

  const exercises: TextbookQuestion[] = doc?.exercises || []
  const answeredCount = exercises.filter((q) => (answers[q.id] || '').trim()).length

  const handleSubmit = async () => {
    if (!answeredCount) { setError('请先作答至少一道题'); return }
    setSubmitting(true)
    setError('')
    try {
      const r = await submitTextbookAnswers({
        studentId, taskId,
        assignmentTitle: title,
        subject: String(doc?.meta?.subject || '数学'),
        answers: exercises
          .filter((q) => (answers[q.id] || '').trim())
          .map((q) => ({ ...q, questionId: q.id, studentAnswer: answers[q.id] || '' })),
      })
      setResult(r)
      // 滚动到结果区
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败')
    } finally {
      setSubmitting(false)
    }
  }

  const resultMap = useMemo(() => {
    const m: Record<string, SubmitResult['results'][number]> = {}
    for (const r of result?.results || []) m[r.questionId] = r
    return m
  }, [result])

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
        <DashboardHeader title="讲义" backTo="/student/my-textbooks" featureNavRole="student" />
        <div className="py-20 text-center text-[#86909C]">加载讲义中…</div>
      </div>
    )
  }

  if (error && !doc) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
        <DashboardHeader title="讲义" backTo="/student/my-textbooks" featureNavRole="student" />
        <div className="mx-auto max-w-2xl px-4 py-16 text-center">
          <p className="mb-4 text-[#F53F3F]">{error}</p>
          <button onClick={() => navigate('/student/my-textbooks')} className="rounded-xl border border-[#E5E6EB] px-5 py-2 text-sm text-[#1D2129] hover:border-blue-500/50">返回我的讲义</button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title={title} subtitle={String(doc?.meta?.subject || '')} backTo="/student/my-textbooks" featureNavRole="student" />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        {result && (
          <div className="mb-6 rounded-2xl border border-blue-500/30 bg-gradient-to-r from-blue-500/10 to-cyan-500/10 p-5">
            <h2 className="mb-2 text-lg font-semibold text-[#1D2129]">练习完成 🎉</h2>
            <div className="flex flex-wrap gap-4 text-sm">
              <span className="text-[#4E5969]">共 <b className="text-[#1D2129]">{result.total}</b> 题</span>
              <span className="text-[#00A870]">答对 <b>{result.correct}</b></span>
              <span className="text-[#F53F3F]">答错 <b>{result.wrong}</b>（已归入错题本）</span>
              {result.skipped > 0 && <span className="text-[#D97706]">需人工批阅 {result.skipped}</span>}
            </div>
            {result.mistakesSaved > 0 && (
              <p className="mt-2 text-xs text-[#4E5969]">错的题已自动加入你的错题本，可在「拍照搜题」页查看并做变式练习。</p>
            )}
          </div>
        )}
        {error && <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-[#F53F3F]">{error}</div>}

        {/* 讲义正文 */}
        {doc && (
          <section className="mb-8">
            {doc.preface && (
              <div className="mb-6 rounded-xl border border-[#E5E6EB]/60 bg-white/40 p-4">
                <MarkdownContent content={doc.preface} />
              </div>
            )}
            {(doc.chapters || []).map((ch) => (
              <div key={ch.id} className="mb-6">
                <h2 className="mb-3 border-l-4 border-blue-500 pl-3 text-lg font-semibold text-[#1D2129]">{ch.title}</h2>
                {(ch.sections || []).map((sec) => (
                  <div key={sec.id} className="mb-4 ml-2">
                    <h3 className="mb-2 text-base font-medium text-[#0A9FCF]">{sec.title}</h3>
                    {(sec.topics || []).map((tp) => {
                      const key = tp.id
                      const open = expanded[key] !== false
                      return (
                        <div key={key} className="mb-3 rounded-xl border border-[#E5E6EB]/60 bg-white/40 p-4">
                          <button
                            onClick={() => setExpanded((p) => ({ ...p, [key]: !open }))}
                            className="mb-2 flex w-full items-center justify-between text-left text-sm font-medium text-[#1D2129]"
                          >
                            <span>{tp.title}</span>
                            <span className="text-[#86909C]">{open ? '−' : '+'}</span>
                          </button>
                          {open && (tp.blocks || []).map((b) => (
                            <div key={b.id} className="mb-3 last:mb-0">
                              {b.type === 'example' && b.question ? (
                                <div className="rounded-lg bg-white/40 p-3">
                                  <p className="mb-1 text-xs font-medium text-[#165DFF]">📝 例题</p>
                                  <MathRenderer text={b.question.stem} className="text-sm leading-relaxed text-[#1D2129]" />
                                  {b.question.answer && (
                                    <div className="mt-2 border-t border-[#E5E6EB]/60 pt-2 text-sm">
                                      <span className="text-[#00A870]">答案：</span>
                                      <MathRenderer text={b.question.answer} displayMode={false} />
                                    </div>
                                  )}
                                  {b.question.analysis && <MarkdownContent content={b.question.analysis} />}
                                </div>
                              ) : (
                                <MarkdownContent content={b.markdown || ''} />
                              )}
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            ))}
          </section>
        )}

        {/* 课后练习 */}
        {exercises.length > 0 && (
          <section>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-xl font-semibold text-[#1D2129]">课后练习</h2>
              <span className="text-sm text-[#86909C]">已作答 {answeredCount}/{exercises.length}</span>
            </div>
            <div className="space-y-4">
              {exercises.map((q, i) => (
                <TextbookPracticeCard
                  key={q.id}
                  question={q}
                  index={i}
                  value={answers[q.id] || ''}
                  onChange={(v) => setAnswers((p) => ({ ...p, [q.id]: v }))}
                  submitted={!!result}
                  result={resultMap[q.id]}
                />
              ))}
            </div>
            {!result && (
              <button
                onClick={() => void handleSubmit()}
                disabled={submitting || !answeredCount}
                className="mt-6 w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? '提交中…' : answeredCount ? `提交作答（${answeredCount} 题）` : '请先作答'}
              </button>
            )}
            {result && (
              <button
                onClick={() => navigate('/student/my-textbooks')}
                className="mt-6 w-full rounded-xl border border-[#E5E6EB] px-6 py-3 text-sm text-[#1D2129] hover:border-blue-500/50"
              >
                返回我的讲义
              </button>
            )}
          </section>
        )}

        {doc && exercises.length === 0 && (
          <p className="rounded-xl border border-[#E5E6EB]/60 bg-white/40 p-6 text-center text-sm text-[#4E5969]">
            这份讲义没有课后练习，好好阅读正文吧 📖
          </p>
        )}
      </main>
    </div>
  )
}
