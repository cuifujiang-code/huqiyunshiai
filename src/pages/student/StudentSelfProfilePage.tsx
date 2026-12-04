/**
 * 学生端 · 我的档案（C 端自助）
 *
 * 学生注册后自动建档，可在此：
 *  - 完善年级/成绩
 *  - 生成家长邀请码（给家长绑定）
 *  - 绑定老师（附加关系，可选）
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'

export default function StudentSelfProfilePage() {
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const [teacherCode, setTeacherCode] = useState('')
  const [bindMsg, setBindMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({ name: '', grade: '高一', score: '' })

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
      const j = await api('/profile')
      setData(j)
      setForm({
        name: j.profile?.name || '',
        grade: j.profile?.grade || '高一',
        score: String(j.profile?.academic_baseline?.total_score ?? ''),
      })
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => { void load() }, [load])

  const save = async () => {
    setSaving(true)
    try {
      await api('/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: form.name,
          grade: form.grade,
          academic_baseline: { total_score: Number(form.score) || 0 },
        }),
      })
      await load()
    } catch (e: any) {
      setErr(e?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const bindTeacher = async () => {
    setBindMsg('')
    try {
      await api('/bind-teacher', { method: 'POST', body: JSON.stringify({ code: teacherCode }) })
      setBindMsg('绑定成功')
      setTeacherCode('')
      await load()
    } catch (e: any) {
      setBindMsg(e?.message || '绑定失败')
    }
  }

  const copyCode = async () => {
    const code = data?.parentInviteCode || ''
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* ignore */ }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <span className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[880px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">我的档案</h1>
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-600">自助建档</span>
          <a href="/student/assignments" className="ml-auto rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
            我的作业 →
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-[880px] space-y-4 px-6 py-6">
        {err && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}

        {/* 基础信息 */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-[14px] font-semibold text-slate-800">基础信息</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[12px] text-slate-600">姓名</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] text-slate-600">年级</span>
              <select value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })}
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400">
                {['高一', '高二', '高三'].map((g) => <option key={g}>{g}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] text-slate-600">当前总分</span>
              <input value={form.score} onChange={(e) => setForm({ ...form, score: e.target.value.replace(/\D/g, '') })}
                placeholder="如 46"
                className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400" />
            </label>
          </div>
          <button onClick={save} disabled={saving}
            className="mt-4 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
            {saving ? '保存中…' : '保存档案'}
          </button>
        </section>

        {/* 家长邀请码 */}
        <section className="rounded-xl border-2 border-blue-100 bg-gradient-to-br from-blue-50 to-white p-6">
          <div className="flex flex-wrap items-center gap-6">
            <div className="min-w-0 flex-1">
              <h2 className="text-[14px] font-semibold text-slate-800">邀请家长绑定</h2>
              <p className="mt-1 text-[12px] leading-5 text-slate-600">
                把下面的邀请码发给家长，家长注册后在「绑定孩子」输入即可查看你的学涯路线图。
              </p>
              <div className="mt-3 flex items-center gap-2">
                <span className="rounded-lg bg-white px-4 py-2 font-mono text-[22px] font-bold tracking-[0.3em] text-blue-700 shadow-sm">
                  {data?.parentInviteCode || '------'}
                </span>
                <button onClick={copyCode} className="rounded-md border border-blue-200 bg-white px-3 py-2 text-[12px] text-blue-700 hover:bg-blue-50">
                  {copied ? '✓ 已复制' : '复制'}
                </button>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[11px] text-slate-500">已绑定家长</div>
              <div className="mt-1 text-[20px] font-semibold text-slate-800">{data?.parents?.length || 0}</div>
            </div>
          </div>
        </section>

        {/* 绑定老师（附加） */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-[14px] font-semibold text-slate-800">绑定老师（可选）</h2>
          <p className="mt-1 text-[12px] text-slate-500">
            绑定后老师能在学情看板看到你，并推送补救微卷。不绑定也不影响你独立使用。
          </p>
          {data?.hasTeacher ? (
            <div className="mt-3 inline-flex items-center gap-2 rounded-md bg-emerald-50 px-3 py-2 text-[12px] text-emerald-700">
              ✓ 已绑定老师（{data.teachers?.length || 1} 位）
            </div>
          ) : (
            <div className="mt-3 flex gap-2">
              <input
                value={teacherCode}
                onChange={(e) => setTeacherCode(e.target.value)}
                placeholder="输入老师手机号或邀请码"
                className="flex-1 rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400"
              />
              <button onClick={bindTeacher} className="shrink-0 rounded-md bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-900">
                绑定
              </button>
            </div>
          )}
          {bindMsg && <p className="mt-2 text-[12px] text-slate-600">{bindMsg}</p>}
        </section>

        {/* 我的规划 */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-slate-800">我的学涯规划</h2>
            <a href="/parent/roadmap" className="text-[12px] text-blue-600 hover:underline">查看路线图 →</a>
          </div>
          {data?.plans?.length ? (
            <div className="mt-3 space-y-2">
              {data.plans.map((p: any) => (
                <div key={p.id} className="rounded-md border border-slate-200 px-3 py-2 text-[12px] text-slate-700">
                  {p.title}
                  <span className="ml-2 rounded bg-slate-100 px-1.5 text-[10px] text-slate-500">{p.status}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-slate-400">还没有规划。做完一次诊断后系统会自动生成建议。</p>
          )}
        </section>
      </main>
    </div>
  )
}
