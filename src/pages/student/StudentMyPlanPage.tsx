/**
 * 学生端 · 我的规划
 * 诊断完成后系统自动生成的 30 天规划，在这里以时间轴呈现。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { daysBetween, fmtDate } from '../../lib/dateSafe'

const STATUS_META: Record<string, { text: string; cls: string }> = {
  pending: { text: '待启动', cls: 'bg-slate-100 text-slate-600' },
  active: { text: '进行中', cls: 'bg-blue-50 text-blue-700' },
  at_risk: { text: '需关注', cls: 'bg-red-50 text-red-700' },
  achieved: { text: '已达标', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { text: '未达标', cls: 'bg-slate-100 text-slate-500' },
}

export default function StudentMyPlanPage() {
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/student-self/plan', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      if (j?.success) setData(j)
      else setErr(j?.message || '加载失败')
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  // 诊断触发红灯或家长调整规划后，回到页面即刻刷新进度
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    window.addEventListener('visibilitychange', onVisible)
    return () => window.removeEventListener('visibilitychange', onVisible)
  }, [load])

  const nodes = data?.nodes || []
  const plan = data?.plan

  const stats = useMemo(() => {
    if (!nodes.length) return { totalDays: 0, red: 0, avg: 0 }
    const start = nodes.reduce((m: string, n: any) => (n.period_start < m ? n.period_start : m), nodes[0].period_start)
    const end = nodes.reduce((m: string, n: any) => (n.period_end > m ? n.period_end : m), nodes[0].period_end)
    const rates = nodes.map((n: any) => {
      const c = Number(n.metric?.current ?? 0)
      const t = Number(n.metric?.target ?? 1) || 1
      return Math.min(1, c / t)
    })
    return {
      totalDays: daysBetween(start, end),
      red: nodes.filter((n: any) => n.risk_level === 'red' || n.status === 'at_risk').length,
      avg: rates.length ? Math.round((rates.reduce((a: number, b: number) => a + b, 0) / rates.length) * 100) : 0,
    }
  }, [nodes])

  const gantt = useMemo(() => {
    if (!nodes.length) return []
    const start = nodes.reduce((m: string, n: any) => (n.period_start < m ? n.period_start : m), nodes[0].period_start)
    const end = nodes.reduce((m: string, n: any) => (n.period_end > m ? n.period_end : m), nodes[0].period_end)
    const span = Math.max(1, daysBetween(start, end))
    return nodes.map((n: any) => ({
      ...n,
      left: (daysBetween(start, n.period_start) / span) * 100,
      width: Math.max(6, (daysBetween(n.period_start, n.period_end) / span) * 100),
    }))
  }, [nodes])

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
        <div className="mx-auto flex max-w-[980px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <h1 className="text-[16px] font-semibold text-slate-800">我的规划</h1>
          <button
            onClick={() => void load()}
            disabled={loading}
            className="ml-auto rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            {loading ? '刷新中…' : '刷新进度'}
          </button>
          <a href="/student/profile" className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
            我的档案 →
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-[980px] space-y-4 px-6 py-6">
        {err && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}

        {!data?.hasPlan && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-8 py-14 text-center">
            <svg viewBox="0 0 170 115" className="mx-auto h-28 w-40" aria-hidden>
              <rect x="20" y="14" width="130" height="88" rx="8" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
              <path d="M38 84h96" stroke="#94a3b8" strokeWidth="2" />
              <rect x="42" y="52" width="30" height="9" rx="4.5" fill="#bfdbfe" />
              <rect x="78" y="38" width="40" height="9" rx="4.5" fill="#93c5fd" />
              <circle cx="42" cy="84" r="4" fill="#3b82f6" />
              <circle cx="90" cy="84" r="4" fill="#3b82f6" />
              <circle cx="134" cy="84" r="4" fill="#3b82f6" />
              <path d="M122 16l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" fill="#fbbf24" />
            </svg>
            <p className="mt-3 text-[15px] font-medium text-slate-700">你的提分路线还没画出来</p>
            <p className="mt-1.5 text-xs text-slate-500">完成一次试卷诊断，系统会自动生成 30 天规划并标记薄弱点</p>
            <a href="/student/paper-analysis" className="mt-5 inline-block rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">去做一次诊断</a>
          </div>
        )}

        {data?.hasPlan && plan && (
          <>
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-start gap-6">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[17px] font-semibold text-slate-800">{plan.title}</h2>
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600">系统自动生成</span>
                  </div>
                  <p className="mt-2 text-[13px] leading-6 text-slate-600">{plan.roadmap_summary}</p>
                </div>
                <div className="grid shrink-0 grid-cols-3 gap-3">
                  {[
                    { k: '总周期', v: `${stats.totalDays} 天` },
                    { k: '阶段', v: String(nodes.length) },
                    { k: '需关注', v: String(stats.red) },
                  ].map((x) => (
                    <div key={x.k} className="rounded-lg bg-slate-50 px-3.5 py-2.5 text-center">
                      <div className="text-[10px] text-slate-500">{x.k}</div>
                      <div className={`mt-1 text-[15px] font-semibold ${x.k === '需关注' && stats.red > 0 ? 'text-red-600' : 'text-slate-800'}`}>{x.v}</div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="mb-3 text-[13px] font-semibold text-slate-800">时间轴</h3>
              <div className="relative h-16">
                <div className="absolute inset-x-0 top-7 h-px bg-slate-200" />
                {gantt.map((n: any, i: number) => (
                  <div
                    key={n.id}
                    className="absolute h-7 rounded-md text-[10px] leading-7 text-white shadow-sm"
                    style={{
                      left: `${n.left}%`,
                      width: `${n.width}%`,
                      top: `${10 + (i % 2) * 20}px`,
                      background: n.risk_level === 'red' ? '#ef4444' : n.status === 'achieved' ? '#10b981' : '#3b82f6',
                    }}
                    title={n.title}
                  >
                    <span className="block truncate px-2">{n.title.slice(0, 12)}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-3">
              {nodes.map((n: any, idx: number) => {
                const st = STATUS_META[n.status] || STATUS_META.pending
                const cur = Number(n.metric?.current ?? 0)
                const tgt = Number(n.metric?.target ?? 1) || 1
                const pct = Math.min(100, Math.round((cur / tgt) * 100))
                return (
                  <div key={n.id} className="rounded-xl border border-slate-200 bg-white p-5">
                    <div className="flex items-start gap-4">
                      <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${
                        n.risk_level === 'red' ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-600'
                      }`}>{idx + 1}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-[14px] font-semibold text-slate-800">{n.title}</h4>
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${st.cls}`}>{st.text}</span>
                          <span className="text-[11px] text-slate-400">
                            {fmtDate(n.period_start)} → {fmtDate(n.period_end)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[12px] leading-5 text-slate-600">{n.description}</p>
                        {n.risk_reason && (
                          <p className="mt-1.5 rounded bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">{n.risk_reason}</p>
                        )}
                        {n.metric && (
                          <div className="mt-2.5 max-w-sm">
                            <div className="mb-1 flex justify-between text-[11px] text-slate-500">
                              <span>{n.metric.name || '达标率'}</span>
                              <span>{pct}%</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                              <div className={`h-full ${pct >= 80 ? 'bg-emerald-500' : pct >= 60 ? 'bg-blue-500' : 'bg-amber-500'}`} style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </section>
          </>
        )}
      </main>
    </div>
  )
}
