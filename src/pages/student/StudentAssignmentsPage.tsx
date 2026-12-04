/**
 * 学生端 · 我的作业
 *
 * 老师推送的补救微卷 / 系统自动巩固卷，学生可查看并在线作答。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'

interface Assignment {
  id: string
  source: string
  title: string
  subject: string
  questions: any[]
  status: string
  created_at: string
  answer_sheet?: Record<string, string>
}

const SOURCE_LABEL: Record<string, { text: string; cls: string }> = {
  teacher_remedy: { text: '老师推送', cls: 'bg-blue-50 text-blue-700' },
  auto_remedy: { text: '系统生成', cls: 'bg-emerald-50 text-emerald-700' },
  manual: { text: '手动布置', cls: 'bg-slate-100 text-slate-600' },
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待完成',
  in_progress: '进行中',
  submitted: '已提交',
  reviewed: '已批改',
}

/** 把题目里的 $...$ 渲染成公式 */
function renderStem(html: string): string {
  const esc = (v: string) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const stripped = String(html || '').replace(/<img[^>]*>/gi, '［图］').replace(/<(?!\/?span)[^>]+>/g, ' ')
  return stripped
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, l) => {
      try { return katex.renderToString(l.trim(), { throwOnError: false, displayMode: true, strict: 'ignore' }) } catch { return esc(l) }
    })
    .replace(/\$([^$\n]+?)\$/g, (_m, l) => {
      try { return katex.renderToString(l.trim(), { throwOnError: false, strict: 'ignore' }) } catch { return esc(l) }
    })
}

function fmt(ts: string) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export default function StudentAssignmentsPage() {
  const [rows, setRows] = useState<Assignment[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [active, setActive] = useState<Assignment | null>(null)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [gradeMsg, setGradeMsg] = useState('')

  const api = useCallback(async (path: string, opts: RequestInit = {}) => {
    const token = localStorage.getItem('huaqi.auth.token') || ''
    const res = await fetch(`/api/student-self${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) },
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || j?.success === false) throw new Error(j?.message || `请求失败 ${res.status}`)
    return j
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const j = await api('/assignments')
      setRows(j.assignments || [])
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => { void load() }, [load])

  const open = (a: Assignment) => {
    setActive(a)
    setAnswers(a.answer_sheet || {})
  }

  const submit = async () => {
    if (!active) return
    setSubmitting(true)
    try {
      const j = await api(`/assignments/${active.id}/submit`, { method: 'POST', body: JSON.stringify({ answers }) })
      const g = j?.assignment?.grade || j?.grade
      if (g) {
        setGradeMsg(`判分完成：答对 ${g.correct} 题、答错 ${g.wrong} 题${g.newMistakes ? `，${g.newMistakes} 道错题已归入错题本` : ''}${g.skipped ? `（${g.skipped} 题暂无标准答案，已保留作答）` : ''}`)
      } else {
        setGradeMsg('已提交，老师会尽快批阅')
      }
      setActive(null)
      await load()
    } catch (e: any) {
      setErr(e?.message || '提交失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[880px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">我的作业</h1>
          <span className="text-xs text-slate-500">{rows.length} 份</span>
          <a href="/student/profile" className="ml-auto rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
            我的档案 →
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-[880px] px-6 py-6">
        {loading && <p className="text-sm text-slate-500">加载中…</p>}
        {err && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        {gradeMsg && !err && (
          <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{gradeMsg}</div>
        )}

        {!loading && rows.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-8 py-14 text-center">
            <svg viewBox="0 0 160 110" className="mx-auto h-28 w-40" aria-hidden>
              <rect x="30" y="16" width="84" height="82" rx="7" fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="2" />
              <rect x="44" y="8" width="84" height="82" rx="7" fill="#ffffff" stroke="#94a3b8" strokeWidth="2" />
              <rect x="58" y="28" width="48" height="6" rx="3" fill="#93c5fd" />
              <rect x="58" y="44" width="54" height="4" rx="2" fill="#e2e8f0" />
              <rect x="58" y="56" width="42" height="4" rx="2" fill="#e2e8f0" />
              <circle cx="126" cy="78" r="19" fill="#dbeafe" />
              <path d="M118 78l6 6 11-12" fill="none" stroke="#2563eb" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <p className="mt-3 text-[15px] font-medium text-slate-700">作业箱还是空的</p>
            <p className="mt-1.5 text-xs text-slate-500">老师布置针对性作业后，会直接出现在这里，可在线作答</p>
            <a href="/student/profile" className="mt-5 inline-block rounded-md border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">去看看我的档案</a>
          </div>
        )}

        <div className="space-y-3">
          {rows.map((a) => {
            const src = SOURCE_LABEL[a.source] || SOURCE_LABEL.manual
            return (
              <button
                key={a.id}
                onClick={() => open(a)}
                className="w-full rounded-xl border border-slate-200 bg-white p-5 text-left transition hover:border-blue-300 hover:shadow-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${src.cls}`}>{src.text}</span>
                  <h3 className="text-[14px] font-semibold text-slate-800">{a.title}</h3>
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${
                    a.status === 'submitted' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
                  }`}>
                    {STATUS_LABEL[a.status] || a.status}
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-500">
                  {a.subject} · {a.questions?.length || 0} 题 · {fmt(a.created_at)}
                </div>
              </button>
            )
          })}
        </div>
      </main>

      {/* 作答弹窗 */}
      {active && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-800">{active.title}</h3>
                <p className="text-[11px] text-slate-500">{active.questions?.length || 0} 题 · 在线作答</p>
              </div>
              <button onClick={() => setActive(null)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100">✕</button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {(active.questions || []).map((q: any, i: number) => (
                <div key={q.id || i} className="rounded-lg border border-slate-200 p-3.5">
                  <div className="text-[13px] leading-6 text-slate-700">
                    <span className="mr-1 font-semibold">{i + 1}.</span>
                    <span className="[&_.katex]:text-[13px]" dangerouslySetInnerHTML={{ __html: renderStem(String(q.content || '')) }} />
                  </div>
                  <input
                    value={answers[q.id || String(i)] || ''}
                    onChange={(e) => setAnswers({ ...answers, [q.id || String(i)]: e.target.value })}
                    placeholder="写下你的答案…"
                    className="mt-2 w-full rounded-md border border-slate-200 px-3 py-2 text-[13px] outline-none focus:border-blue-400"
                  />
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <span className="mr-auto text-[11px] text-slate-400">提交后老师可查看你的作答</span>
              <button onClick={() => setActive(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">
                稍后再做
              </button>
              <button
                onClick={submit}
                disabled={submitting}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {submitting ? '提交中…' : '提交作业'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
