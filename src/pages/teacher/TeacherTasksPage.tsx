/**
 * 老师待办中心
 *
 * 家长端提交的补救审核请求落在这里，老师通过/驳回。
 * 通过后任务标记 done（后续可推送微卷到学生端）。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'

interface Task {
  id: string
  task_type: string
  title: string
  detail: any
  status: string
  student_name?: string
  created_at: string
}

function fmt(ts: string) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export default function TeacherTasksPage() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [tab, setTab] = useState<'pending' | 'all'>('pending')
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [inviteCode, setInviteCode] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/teacher/tasks?status=${tab === 'pending' ? 'pending' : 'all'}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      if (!j?.success) throw new Error(j?.message || '加载失败')
      setTasks(j.tasks || [])
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [tab])

  useEffect(() => { void load() }, [load])

  // 老师专属邀请码（学生绑定用）
  useEffect(() => {
    ;(async () => {
      try {
        const token = localStorage.getItem('huaqi.auth.token') || ''
        const res = await fetch('/api/teacher/tasks/invite-code', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        })
        const j = await res.json()
        if (j?.success && j.inviteCode) setInviteCode(j.inviteCode)
      } catch { /* ignore */ }
    })()
  }, [])

  const handle = async (id: string, action: 'approve' | 'reject') => {
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/teacher/tasks/${id}/handle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ action }),
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.message || '操作失败')
      await load()
    } catch (e: any) {
      setErr(e?.message || '操作失败')
    }
  }

  const pendingCount = tasks.filter((t) => t.status === 'pending').length

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1000px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">消息待办</h1>
          {pendingCount > 0 && (
            <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-medium text-white">
              {pendingCount}
            </span>
          )}
          <div className="ml-auto flex gap-1 rounded-lg bg-slate-100 p-1">
            {([['pending', '待处理'], ['all', '全部']] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`rounded-md px-3 py-1 text-[12px] ${
                  tab === k ? 'bg-white font-medium text-slate-800 shadow-sm' : 'text-slate-500'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {inviteCode && (
            <div className="flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5">
              <span className="text-[11px] text-blue-600">学生绑定码</span>
              <span className="font-mono text-[13px] font-semibold tracking-wider text-blue-800">{inviteCode}</span>
            </div>
          )}
          <button onClick={load} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
            刷新
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1000px] px-6 py-6">
        {loading && <p className="text-sm text-slate-500">加载中…</p>}
        {err && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {!loading && !err && tasks.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center">
            <p className="text-sm text-slate-500">暂无待办</p>
            <p className="mt-1 text-[12px] text-slate-400">家长在路线图里提交补救审核后会出现在这里</p>
          </div>
        )}

        <div className="space-y-3">
          {tasks.map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-start gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-50 text-sm">⚠</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-semibold text-slate-800">{t.title}</h3>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        t.status === 'pending'
                          ? 'bg-amber-50 text-amber-700'
                          : t.status === 'done'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {t.status === 'pending' ? '待处理' : t.status === 'done' ? '已通过' : '已驳回'}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {t.student_name ? `学生：${t.student_name} · ` : ''}
                    {fmt(t.created_at)}
                  </div>
                  {Array.isArray(t.detail?.topics) && t.detail.topics.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {t.detail.topics.map((k: string) => (
                        <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{k}</span>
                      ))}
                      {t.detail.questionCount ? (
                        <span className="text-[11px] text-slate-400">· 微卷 {t.detail.questionCount} 题</span>
                      ) : null}
                    </div>
                  )}
                  {t.detail?.advice && (
                    <p className="mt-2 whitespace-pre-line rounded bg-slate-50 p-2.5 text-[11px] leading-5 text-slate-600">
                      {String(t.detail.advice).slice(0, 180)}
                    </p>
                  )}
                </div>
                {t.status === 'pending' && (
                  <div className="flex shrink-0 gap-2">
                    <button
                      onClick={() => handle(t.id, 'reject')}
                      className="rounded-md border border-slate-200 px-3 py-1.5 text-[12px] text-slate-600 hover:bg-slate-50"
                    >
                      驳回
                    </button>
                    <button
                      onClick={() => handle(t.id, 'approve')}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-700"
                    >
                      通过并推送
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  )
}
