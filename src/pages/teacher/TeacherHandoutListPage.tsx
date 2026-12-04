/**
 * 我的讲义 · 列表页
 * 按最近编辑排序，点击进入工作台继续编辑；支持删除与分页。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

interface DocRow {
  id: string
  title: string
  template: 'handout' | 'exam'
  status: 'draft' | 'published' | 'archived'
  version: number
  published_at?: string | null
  updated_at: string
}

const STATUS_MAP: Record<string, { text: string; cls: string }> = {
  draft: { text: '草稿', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  published: { text: '已发布', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  archived: { text: '已归档', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
}

function fmt(ts?: string | null) {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function EmptyDocs({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-8 py-14 text-center">
      <svg viewBox="0 0 140 110" className="mx-auto h-28 w-36" aria-hidden>
        <rect x="22" y="14" width="74" height="88" rx="5" fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="2" />
        <rect x="34" y="6" width="74" height="88" rx="5" fill="#ffffff" stroke="#94a3b8" strokeWidth="2" />
        <rect x="46" y="22" width="42" height="6" rx="3" fill="#93c5fd" />
        <rect x="46" y="38" width="50" height="4" rx="2" fill="#e2e8f0" />
        <rect x="46" y="50" width="46" height="4" rx="2" fill="#e2e8f0" />
        <rect x="46" y="62" width="34" height="4" rx="2" fill="#e2e8f0" />
        <circle cx="111" cy="80" r="16" fill="#dbeafe" />
        <path d="M105 80l4 4 8-9" fill="none" stroke="#2563eb" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <p className="mt-3 text-[15px] font-medium text-slate-700">这里还空着，等你写下第一份讲义</p>
      <p className="mt-1.5 text-xs text-slate-500">排版一次，随时回来修改，还能一键导出印刷级 PDF</p>
      <button onClick={onCreate} className="mt-5 rounded-md bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700">
        新建第一份讲义
      </button>
    </div>
  )
}

export default function TeacherHandoutListPage() {
  const navigate = useNavigate()
  const [rows, setRows] = useState<DocRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)
  const [total, setTotal] = useState(0)
  const PAGE = 20

  const token = () => localStorage.getItem('huaqi.auth.token') || ''

  const fetchPage = useCallback(async (offset: number) => {
    const res = await fetch(`/api/teacher/handout-documents?limit=${PAGE}&offset=${offset}`, {
      headers: token() ? { Authorization: `Bearer ${token()}` } : {},
    })
    const j = await res.json()
    if (!j?.success) throw new Error(j?.message || '加载失败')
    return { docs: (j.documents || []) as DocRow[], total: Number(j.total || 0) }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const r = await fetchPage(0)
      setRows(r.docs)
      setTotal(r.total)
    } catch (e: any) {
      setError(e?.message || '加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [fetchPage])

  const loadMore = async () => {
    setLoadingMore(true)
    try {
      const r = await fetchPage(rows.length)
      setRows((prev) => [...prev, ...r.docs])
      setTotal(r.total)
    } catch (e: any) {
      setError(e?.message || '加载失败，请稍后重试')
    } finally {
      setLoadingMore(false)
    }
  }

  const remove = async (id: string, title: string) => {
    if (!window.confirm(`确定要删除《${title}》吗？删除后无法恢复。`)) return
    setDeleting(id)
    setNotice('')
    try {
      const res = await fetch(`/api/teacher/handout-documents?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: token() ? { Authorization: `Bearer ${token()}` } : {},
      })
      const j = await res.json()
      if (!j?.success) throw new Error(j?.message || '删除失败')
      setRows((prev) => prev.filter((x) => x.id !== id))
      setTotal((n) => Math.max(0, n - 1))
      setNotice(`已删除《${title}》`)
    } catch (e: any) {
      setError(e?.message || '删除失败，请稍后重试')
    } finally {
      setDeleting(null)
    }
  }

  useEffect(() => { void load() }, [load])

  const createNew = async () => {
    try {
      const res = await fetch('/api/teacher/handout-documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
        body: JSON.stringify({ title: '未命名讲义', template: 'handout', blocks_json: { type: 'doc', content: [] }, blocks_html: '' }),
      })
      const j = await res.json()
      if (j?.success && j.document) {
        localStorage.setItem('huaqi.handout.lastDocId', j.document.id)
        navigate(`/teacher/handout-studio?id=${j.document.id}`)
      } else {
        setError(j?.message || '新建失败，请稍后重试')
      }
    } catch {
      setError('网络异常，新建失败，请稍后重试')
    }
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1100px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">我的讲义</h1>
          <span className="text-xs text-slate-500">{rows.length} / {total} 份</span>
          <div className="ml-auto flex gap-2">
            <button onClick={load} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
              刷新
            </button>
            <button onClick={createNew} className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
              新建讲义
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1100px] px-6 py-6">
        {loading && (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" /> 加载中…
          </div>
        )}
        {notice && !error && (
          <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</div>
        )}
        {error && (
          <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
        )}
        {!loading && !error && rows.length === 0 && <EmptyDocs onCreate={createNew} />}

        <div className="grid gap-3">
          {rows.map((r) => {
            const st = STATUS_MAP[r.status] || STATUS_MAP.draft
            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  localStorage.setItem('huaqi.handout.lastDocId', r.id)
                  navigate(`/teacher/handout-studio?id=${r.id}`)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    localStorage.setItem('huaqi.handout.lastDocId', r.id)
                    navigate(`/teacher/handout-studio?id=${r.id}`)
                  }
                }}
                className="flex cursor-pointer items-center gap-4 rounded-lg border border-slate-200 bg-white px-5 py-4 text-left transition hover:border-blue-300 hover:shadow-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-medium text-slate-800">{r.title}</span>
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${st.cls}`}>{st.text}</span>
                    {r.status === 'published' && (
                      <span className="shrink-0 text-[11px] text-slate-400">v{r.version}</span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {r.template === 'exam' ? '纯打印试卷' : '教辅讲义'} · 最近编辑 {fmt(r.updated_at)}
                    {r.published_at ? ` · 发布于 ${fmt(r.published_at)}` : ''}
                  </div>
                </div>
                <button
                  onClick={(e) => { e.stopPropagation(); void remove(r.id, r.title) }}
                  disabled={deleting === r.id}
                  title="删除这份讲义"
                  className="shrink-0 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                >
                  {deleting === r.id ? '删除中…' : '删除'}
                </button>
                <span className="shrink-0 text-sm text-blue-600">继续编辑 →</span>
              </div>
            )
          })}
        </div>

        {rows.length < total && (
          <div className="mt-6 text-center">
            <button
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-md border border-slate-200 bg-white px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-60"
            >
              {loadingMore ? '加载中…' : `加载更多（还有 ${total - rows.length} 份）`}
            </button>
          </div>
        )}
      </main>
    </div>
  )
}
