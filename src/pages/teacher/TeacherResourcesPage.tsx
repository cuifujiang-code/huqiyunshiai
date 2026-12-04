/**
 * 我的资源 · 教师私有数据资产
 * 私有题 / 我的卷子统一管理：改名、改内容、删除、分发给学生。
 * 身份全部由后端从 Bearer token + 绑定表反查，前端不带 teacherId。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'

interface Item {
  id: string
  kind: 'question' | 'paper'
  title: string
  preview: string
  question_count: number
  source_qid?: string | null
  meta?: any
  created_at: string
  updated_at: string
  content_html?: string
}

interface Student { id: string; name: string; grade: string }

type Kind = 'question' | 'paper'

function EmptyRes({ kind, onCreate }: { kind: Kind; onCreate: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-8 py-14 text-center">
      <svg viewBox="0 0 160 110" className="mx-auto h-28 w-40" aria-hidden>
        <rect x="26" y="16" width="76" height="84" rx="6" fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="2" />
        <rect x="40" y="8" width="76" height="84" rx="6" fill="#ffffff" stroke="#94a3b8" strokeWidth="2" />
        <rect x="52" y="26" width="44" height="6" rx="3" fill="#93c5fd" />
        <rect x="52" y="42" width="50" height="4" rx="2" fill="#e2e8f0" />
        <rect x="52" y="54" width="38" height="4" rx="2" fill="#e2e8f0" />
        <circle cx="124" cy="76" r="18" fill={kind === 'paper' ? '#dbeafe' : '#dcfce7'} />
        <path d="M116 76h16M124 68v16" stroke={kind === 'paper' ? '#2563eb' : '#16a34a'} strokeWidth="3" strokeLinecap="round" />
      </svg>
      <p className="mt-3 text-[15px] font-medium text-slate-700">
        {kind === 'question' ? '还没有私有题' : '还没有存入卷子'}
      </p>
      <p className="mt-1.5 text-xs text-slate-500">
        {kind === 'question'
          ? '在工作台选中一道题，点「存私有题」，它就会永久留在你的资源库'
          : '在工作台排好讲义后点「存资源库」，之后可一键分发给学生'}
      </p>
      <button onClick={onCreate} className="mt-5 rounded-md bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700">
        去工作台排版
      </button>
    </div>
  )
}

export default function TeacherResourcesPage() {
  const [kind, setKind] = useState<Kind>('paper')
  const [rows, setRows] = useState<Item[]>([])
  const [total, setTotal] = useState(0)
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [editing, setEditing] = useState<Item | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editHtml, setEditHtml] = useState('')
  const [saving, setSaving] = useState(false)
  const [distributing, setDistributing] = useState<Item | null>(null)
  const [students, setStudents] = useState<Student[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [distLoading, setDistLoading] = useState(false)

  const token = () => localStorage.getItem('huaqi.auth.token') || ''
  const api = useCallback(async (path: string, opts: RequestInit = {}) => {
    const res = await fetch(`/api/teacher${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}), ...(opts.headers || {}) },
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || j?.success === false) throw new Error(j?.message || '请求失败，请稍后重试')
    return j
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    setMsg('')
    try {
      const q = new URLSearchParams({ kind, limit: '60', offset: '0' })
      if (keyword.trim()) q.set('keyword', keyword.trim())
      const j = await api(`/private-items?${q.toString()}`)
      setRows(j.items || [])
      setTotal(Number(j.total || 0))
    } catch (e: any) {
      setErr(e?.message || '加载资源失败')
    } finally {
      setLoading(false)
    }
  }, [api, kind, keyword])

  useEffect(() => { void load() }, [load])

  const openEdit = async (it: Item) => {
    setErr('')
    try {
      const j = await api(`/private-items/${it.id}`)
      const full = j.item || it
      setEditing(full)
      setEditTitle(full.title || '')
      setEditHtml(full.content_html || '')
    } catch (e: any) {
      setErr(e?.message || '打开资源失败')
    }
  }

  const saveEdit = async () => {
    if (!editing) return
    setSaving(true)
    try {
      await api(`/private-items/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: editTitle.trim() || '未命名资源', content_html: editHtml }),
      })
      setMsg('已保存修改')
      setEditing(null)
      await load()
    } catch (e: any) {
      setErr(e?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (it: Item) => {
    if (!window.confirm(`确定删除《${it.title}》吗？此操作不可恢复。`)) return
    try {
      await api(`/private-items/${it.id}`, { method: 'DELETE' })
      setMsg(`已删除《${it.title}》`)
      await load()
    } catch (e: any) {
      setErr(e?.message || '删除失败')
    }
  }

  const openDistribute = async (it: Item) => {
    setErr('')
    setDistributing(it)
    setChosen([])
    setDistLoading(true)
    try {
      const j = await api('/assignable-students')
      setStudents(j.students || [])
    } catch (e: any) {
      setErr(e?.message || '加载学生列表失败')
    } finally {
      setDistLoading(false)
    }
  }

  const doDistribute = async () => {
    if (!distributing) return
    if (!chosen.length) { setErr('请先勾选至少一位学生'); return }
    setDistLoading(true)
    try {
      const j = await api(`/private-items/${distributing.id}/distribute`, {
        method: 'POST', body: JSON.stringify({ studentIds: chosen }),
      })
      setMsg(j?.message || '分发成功')
      setDistributing(null)
    } catch (e: any) {
      setErr(e?.message || '分发失败')
    } finally {
      setDistLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1100px] flex-wrap items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">我的资源</h1>
          <span className="text-xs text-slate-500">共 {total} 份</span>
          <div className="ml-auto flex gap-2">
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void load() }}
              placeholder="搜索标题或内容"
              className="rounded-md border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-blue-400"
            />
            <button onClick={() => void load()} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">搜索</button>
            <a href="/teacher/handout-studio" className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700">去工作台排版</a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1100px] px-6 py-6">
        <div className="mb-4 flex gap-2">
          {([
            { k: 'paper' as Kind, t: '我的卷子' },
            { k: 'question' as Kind, t: '我的私有题' },
          ]).map((tab) => (
            <button
              key={tab.k}
              onClick={() => setKind(tab.k)}
              className={`rounded-md px-4 py-2 text-sm font-medium transition ${kind === tab.k ? 'bg-slate-800 text-white' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
            >
              {tab.t}
            </button>
          ))}
        </div>

        {msg && !err && <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}
        {err && <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{err}</div>}
        {loading && (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" /> 加载中…
          </div>
        )}
        {!loading && !err && rows.length === 0 && <EmptyRes kind={kind} onCreate={() => { window.location.href = '/teacher/handout-studio' }} />}

        <div className="grid gap-3 md:grid-cols-2">
          {rows.map((it) => (
            <div key={it.id} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-[14px] font-medium text-slate-800">{it.title}</h3>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-5 text-slate-500">
                    {String(it.preview || '').replace(/<[^>]+>/g, ' ').slice(0, 110) || '（暂无内容预览）'}
                  </p>
                </div>
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{it.question_count} 题</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                <button onClick={() => void openEdit(it)} className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50">查看 / 编辑</button>
                {kind === 'paper' && (
                  <button onClick={() => void openDistribute(it)} className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs text-blue-700 hover:bg-blue-100">分发给学生</button>
                )}
                <button onClick={() => void remove(it)} className="ml-auto rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600">删除</button>
              </div>
            </div>
          ))}
        </div>
      </main>

      {/* 编辑弹窗 */}
      {editing && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="text-[15px] font-semibold text-slate-800">编辑资源</h3>
              <button onClick={() => setEditing(null)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100">✕</button>
            </div>
            <div className="space-y-3 overflow-y-auto px-5 py-4">
              <label className="block text-xs text-slate-600">标题
                <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
              </label>
              <label className="block text-xs text-slate-600">内容（HTML，公式以 data-math 属性保留）
                <textarea value={editHtml} onChange={(e) => setEditHtml(e.target.value)} rows={14}
                  className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 font-mono text-[12px] leading-5 outline-none focus:border-blue-400" />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button onClick={() => setEditing(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">取消</button>
              <button onClick={() => void saveEdit()} disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
                {saving ? '保存中…' : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 分发弹窗 */}
      {distributing && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-2xl">
            <h3 className="text-[15px] font-semibold text-slate-800">分发《{distributing.title}》</h3>
            <p className="mt-1 text-[11px] text-slate-500">只列出绑定到你名下的学生，作业会直接出现在学生端「我的作业」。</p>
            {distLoading && <p className="mt-4 text-sm text-slate-500">加载学生列表…</p>}
            {!distLoading && !students.length && (
              <div className="mt-4 rounded-lg bg-amber-50 p-4 text-center text-[12px] text-amber-700">
                你还没有绑定学生。让学生在「我的档案」里用你的邀请码绑定后即可分发。
              </div>
            )}
            <div className="mt-3 max-h-[45vh] space-y-2 overflow-y-auto">
              {students.map((s) => {
                const on = chosen.includes(s.id)
                return (
                  <label key={s.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 ${on ? 'border-blue-400 bg-blue-50/50' : 'border-slate-200'}`}>
                    <input type="checkbox" checked={on} onChange={() => setChosen((p) => on ? p.filter((x) => x !== s.id) : [...p, s.id])} className="h-4 w-4 accent-blue-600" />
                    <span className="text-sm text-slate-700">{s.name || '未命名学生'}</span>
                    <span className="ml-auto text-[11px] text-slate-400">{s.grade || ''}</span>
                  </label>
                )
              })}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setDistributing(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">取消</button>
              <button onClick={() => void doDistribute()} disabled={distLoading || !chosen.length} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
                {distLoading ? '分发中…' : `分发给 ${chosen.length} 位学生`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
