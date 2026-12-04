/**
 * 同知识点 3 题即时练
 * 题库优先返回同知识点题，AI 兜底；学生点完即判分、看解析。
 */
import { useEffect, useState } from 'react'
import type { MistakeItem } from '../../lib/fetchMistakeBook'
import { fetchPracticeSet, type PracticeQuestion } from '../../lib/fetchMistakeBook'
import MarkdownContent from '../common/MarkdownContent'

interface Props {
  mistake: MistakeItem
  userId: string
  onClose: () => void
}

function key(s: string): string {
  const t = String(s || '').trim().toUpperCase()
  const m = t.match(/^([A-D])(?![A-Z])/)
  return m ? m[1] : t
}

export default function QuickPracticePanel({ mistake, userId, onClose }: Props) {
  const [loading, setLoading] = useState(true)
  const [questions, setQuestions] = useState<PracticeQuestion[]>([])
  const [kp, setKp] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<Record<number, string>>({})
  const [revealed, setRevealed] = useState<Record<number, boolean>>({})

  useEffect(() => {
    let alive = true
    ;(async () => {
      const r = await fetchPracticeSet(userId, mistake.id)
      if (!alive) return
      setLoading(false)
      if (!r.ok) { setError(r.message); return }
      setQuestions(r.questions)
      setKp(r.knowledgePoint)
    })()
    return () => { alive = false }
  }, [mistake.id, userId])

  const choose = (i: number, opt: string) => {
    if (revealed[i]) return
    setPicked((p) => ({ ...p, [i]: opt }))
    setRevealed((p) => ({ ...p, [i]: true }))
  }

  const done = Object.keys(revealed).length
  const right = questions.reduce((n, q, i) => n + (revealed[i] && key(picked[i] || '') === key(q.answer || '') ? 1 : 0), 0)

  return (
    <div className="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto bg-slate-900/70 p-4 backdrop-blur-sm sm:items-center">
      <div className="my-6 w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-800">同知识点 3 题即时练</h3>
            <p className="mt-0.5 truncate text-xs text-slate-500">知识点：{kp || mistake.knowledge_point || '未标注'} · 题库优先，AI 兜底</p>
          </div>
          <button onClick={onClose} className="shrink-0 rounded-lg border border-slate-200 px-3 py-1 text-sm text-slate-600 hover:bg-slate-50">关闭</button>
        </div>

        <div className="max-h-[72vh] space-y-4 overflow-y-auto px-5 py-4">
          {loading && (
            <div className="flex flex-col items-center py-14">
              <span className="h-10 w-10 animate-spin rounded-full border-4 border-blue-500/25 border-t-blue-500" />
              <p className="mt-4 text-sm text-slate-600">正在从题库匹配同知识点题目…</p>
            </div>
          )}
          {!loading && error && (
            <div className="py-8 text-center">
              <p className="text-sm text-red-600">{error}</p>
              <button onClick={onClose} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">返回错题本</button>
            </div>
          )}
          {!loading && !error && questions.map((q, i) => {
            const isRight = revealed[i] && key(picked[i] || '') === key(q.answer || '')
            return (
              <div key={q.id || i} className="rounded-xl border border-slate-200 p-4">
                <div className="mb-2 flex items-center gap-2 text-[11px] text-slate-500">
                  <span className="rounded bg-blue-50 px-2 py-0.5 font-medium text-blue-600">第 {i + 1} 题</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5">{q.source || '题库'}</span>
                  {revealed[i] && (
                    <span className={`ml-auto font-medium ${isRight ? 'text-emerald-600' : 'text-red-600'}`}>
                      {isRight ? '✓ 答对了' : `✗ 正确答案 ${q.answer || '（见解析）'}`}
                    </span>
                  )}
                </div>
                <div className="text-sm leading-6 text-slate-800"><MarkdownContent content={q.stem} /></div>
                {q.options?.length > 0 ? (
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {q.options.map((opt, k) => {
                      const chosen = picked[i] === opt
                      const correctOpt = key(opt) === key(q.answer || '')
                      return (
                        <button
                          key={`${i}-${k}`}
                          onClick={() => choose(i, opt)}
                          disabled={!!revealed[i]}
                          className={`rounded-lg border px-3 py-2 text-left text-[13px] transition ${
                            revealed[i] && correctOpt ? 'border-emerald-400 bg-emerald-50 text-emerald-700'
                              : revealed[i] && chosen ? 'border-red-400 bg-red-50 text-red-700'
                                : 'border-slate-200 hover:border-blue-400 hover:bg-blue-50'
                          } disabled:cursor-default`}
                        >
                          {opt}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      value={picked[i] || ''}
                      onChange={(e) => setPicked((p) => ({ ...p, [i]: e.target.value }))}
                      disabled={!!revealed[i]}
                      placeholder="写下你的答案"
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-[13px] outline-none focus:border-blue-400 disabled:bg-slate-50"
                    />
                    <button
                      onClick={() => setRevealed((p) => ({ ...p, [i]: true }))}
                      disabled={!!revealed[i] || !(picked[i] || '').trim()}
                      className="rounded-lg bg-blue-600 px-3 py-2 text-[12px] text-white disabled:opacity-50"
                    >
                      查看解析
                    </button>
                  </div>
                )}
                {revealed[i] && q.analysis && (
                  <div className="mt-3 rounded-lg bg-slate-50 p-3 text-[12px] leading-5 text-slate-600">
                    <p className="mb-1 font-medium text-slate-700">解析</p>
                    <MarkdownContent content={q.analysis} />
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {!loading && !error && questions.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-3">
            <span className="text-[12px] text-slate-500">
              已完成 {done} / {questions.length} 题{done > 0 ? ` · 答对 ${right} 题` : ''}
            </span>
            <button onClick={onClose} className="ml-auto rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
              {done === questions.length ? '完成练习' : '先到这里'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
