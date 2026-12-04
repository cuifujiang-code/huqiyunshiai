/**
 * 学生学情详情 · 全端公共组件
 *
 * 老师端 /teacher/student-detail/:userId 与家长端 /parent/roadmap「学情详情」Tab 共用。
 * 数据获取与绑定校验由各端页面/接口负责；老师端可传入 onAssignMistakes 开启「勾选错题→针对性作业」。
 */
import { useMemo, useState } from 'react'
import { daysBetween, fmtDate } from '../../lib/dateSafe'
import katex from 'katex'
import 'katex/dist/katex.min.css'

export interface StudentDetailData {
  student: { id: string; userId?: string; name: string; grade: string; region: string; baseline: any }
  mistakes: any[]
  knowledge: { kp: string; count: number; lost: number; mastery: number }[]
  planData: { plan: any; nodes: any[] } | null
  summary: { totalMistakes: number; avgMastery: number; weakCount: number }
}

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

/** 六维掌握度雷达（SVG，零依赖） */
function Radar({ items }: { items: { kp: string; mastery: number }[] }) {
  const data = items.slice(0, 6)
  if (data.length < 3) return <p className="text-[12px] text-slate-400">知识点不足，无法绘制雷达</p>
  const cx = 130
  const cy = 120
  const R = 78
  const n = data.length
  const pt = (i: number, ratio: number) => {
    const ang = (Math.PI * 2 * i) / n - Math.PI / 2
    return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio]
  }
  const polygon = data.map((d, i) => pt(i, Math.max(0.06, d.mastery / 100)).join(',')).join(' ')
  return (
    <svg viewBox="0 0 260 250" className="w-full max-w-[300px]">
      {[0.25, 0.5, 0.75, 1].map((r) => (
        <polygon key={r} points={data.map((_, i) => pt(i, r).join(',')).join(' ')} fill="none" stroke="#E5E7EB" strokeWidth="1" />
      ))}
      {data.map((_, i) => {
        const [x, y] = pt(i, 1)
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="#E5E7EB" strokeWidth="1" />
      })}
      <polygon points={polygon} fill="rgba(59,130,246,0.25)" stroke="#3B82F6" strokeWidth="2" />
      {data.map((d, i) => {
        const [x, y] = pt(i, 1.18)
        return (
          <text key={d.kp} x={x} y={y} textAnchor="middle" dominantBaseline="middle" fontSize="9" fill="#6B7280">
            {d.kp.length > 6 ? `${d.kp.slice(0, 6)}…` : d.kp}
          </text>
        )
      })}
    </svg>
  )
}

/** 空态插画：没有规划 */
function EmptyPlan() {
  return (
    <div className="flex h-full min-h-[210px] flex-col items-center justify-center px-4 text-center">
      <svg viewBox="0 0 180 120" className="h-24 w-36" aria-hidden>
        <rect x="20" y="18" width="140" height="88" rx="8" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
        <line x1="36" y1="88" x2="150" y2="88" stroke="#94a3b8" strokeWidth="2" />
        <rect x="40" y="56" width="34" height="10" rx="5" fill="#bfdbfe" />
        <rect x="84" y="42" width="46" height="10" rx="5" fill="#93c5fd" />
        <circle cx="40" cy="88" r="4" fill="#3b82f6" />
        <circle cx="92" cy="88" r="4" fill="#3b82f6" />
        <circle cx="146" cy="88" r="4" fill="#3b82f6" />
        <path d="M128 20l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" fill="#fbbf24" />
      </svg>
      <p className="mt-2 text-[13px] font-medium text-slate-600">还没有学涯规划</p>
      <p className="mt-1 text-[11px] text-slate-400">完成一次诊断，或由老师/家长生成规划后，进度会在这里展开</p>
    </div>
  )
}

/** 空态插画：没有错题 */
function EmptyMistakes() {
  return (
    <div className="flex flex-col items-center py-8 text-center">
      <svg viewBox="0 0 170 110" className="h-24 w-36" aria-hidden>
        <path d="M40 16h78a8 8 0 0 1 8 8v70a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8V24a8 8 0 0 1 8-8z" fill="#f0fdf4" stroke="#86efac" strokeWidth="2" />
        <path d="M52 40h54M52 56h42M52 72h30" stroke="#bbf7d0" strokeWidth="5" strokeLinecap="round" />
        <circle cx="126" cy="76" r="22" fill="#dcfce7" />
        <path d="M116 76l7 7 14-15" fill="none" stroke="#16a34a" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <p className="mt-2 text-[13px] font-medium text-slate-600">目前没有错题记录</p>
      <p className="mt-1 text-[11px] text-slate-400">诊断后错题会自动归集到这里，方便逐题攻克</p>
    </div>
  )
}

export default function StudentProfileView({
  data,
  showStudentHeader = false,
  onAssignMistakes,
}: {
  data: StudentDetailData
  showStudentHeader?: boolean
  /** 老师端传入后开启勾选错题 + 一键布置针对性作业；家长端不传 */
  onAssignMistakes?: (ids: string[]) => Promise<string>
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [assigning, setAssigning] = useState(false)
  const [assignMsg, setAssignMsg] = useState('')

  const gantt = useMemo(() => {
    const nodes = data?.planData?.nodes || []
    if (!nodes.length) return []
    const start = nodes.reduce((m: string, n: any) => (n.period_start < m ? n.period_start : m), nodes[0].period_start)
    const end = nodes.reduce((m: string, n: any) => (n.period_end > m ? n.period_end : m), nodes[0].period_end)
    const span = Math.max(1, daysBetween(start, end))
    return nodes.map((n: any) => ({
      ...n,
      left: (daysBetween(start, n.period_start) / span) * 100,
      width: Math.max(6, (daysBetween(n.period_start, n.period_end) / span) * 100),
    }))
  }, [data])

  const toggle = (id: string) => {
    setSelected((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  const assign = async () => {
    if (!onAssignMistakes || !selected.length) return
    setAssigning(true)
    setAssignMsg('')
    try {
      const msg = await onAssignMistakes(selected)
      setAssignMsg(msg || '已布置成功')
      setSelected([])
    } catch (e: any) {
      setAssignMsg(e?.message || '布置失败，请稍后重试')
    } finally {
      setAssigning(false)
    }
  }

  return (
    <div className="space-y-4">
      {showStudentHeader && (
        <section className="rounded-xl border border-slate-200 bg-white px-5 py-4">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="text-[16px] font-semibold text-slate-800">{data.student.name || '未命名学生'}</h2>
            <span className="text-[11px] text-slate-500">{data.student.grade} · {data.student.region || '浙江'}</span>
            <span className="ml-auto rounded bg-blue-50 px-2 py-0.5 text-[10px] text-blue-600">学情详情 · 与家长端同源数据</span>
          </div>
        </section>
      )}

      <section className="grid grid-cols-3 gap-3">
        {[
          { k: '错题总数', v: data.summary.totalMistakes },
          { k: '平均掌握度', v: `${data.summary.avgMastery}%` },
          { k: '薄弱知识点', v: data.summary.weakCount },
        ].map((x) => (
          <div key={x.k} className="rounded-xl border border-slate-200 bg-white px-5 py-4">
            <div className="text-[11px] text-slate-500">{x.k}</div>
            <div className="mt-1 text-[22px] font-semibold text-slate-800">{x.v}</div>
          </div>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="mb-2 text-[13px] font-semibold text-slate-800">知识点掌握度</h2>
          <Radar items={data.knowledge} />
          <div className="mt-2 space-y-1">
            {data.knowledge.slice(0, 6).map((k) => (
              <div key={k.kp} className="flex items-center justify-between text-[11px]">
                <span className="truncate text-slate-600">{k.kp}</span>
                <span className={k.mastery < 60 ? 'font-medium text-red-600' : 'text-slate-500'}>{k.mastery}%</span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-slate-800">学涯规划进度</h2>
            {data.planData?.plan && <span className="text-[11px] text-slate-500">{data.planData.plan.title}</span>}
          </div>
          {!data.planData ? <EmptyPlan /> : (
            <>
              <div className="relative h-14">
                <div className="absolute inset-x-0 top-6 h-px bg-slate-200" />
                {gantt.map((n: any, i: number) => (
                  <div
                    key={n.id}
                    className="absolute h-6 rounded text-[10px] leading-6 text-white"
                    style={{
                      left: `${n.left}%`, width: `${n.width}%`, top: `${8 + (i % 2) * 18}px`,
                      background: n.risk_level === 'red' ? '#ef4444' : n.status === 'achieved' ? '#10b981' : '#3b82f6',
                    }}
                    title={n.title}
                  >
                    <span className="block truncate px-1.5">{n.title.slice(0, 10)}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 space-y-1.5">
                {data.planData.nodes.map((n: any) => (
                  <div key={n.id} className="flex items-center gap-2 text-[11px]">
                    <span className={`h-1.5 w-1.5 rounded-full ${n.risk_level === 'red' ? 'bg-red-500' : 'bg-slate-300'}`} />
                    <span className="truncate text-slate-700">{n.title}</span>
                    <span className="ml-auto shrink-0 text-slate-400">{fmtDate(n.period_start)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-[13px] font-semibold text-slate-800">
            最近错题明细<span className="ml-2 text-[11px] font-normal text-slate-400">{data.mistakes.length} 条</span>
          </h2>
          {onAssignMistakes && data.mistakes.length > 0 && (
            <div className="ml-auto flex items-center gap-2">
              <span className="text-[11px] text-slate-500">已选 {selected.length} 道</span>
              <button
                onClick={assign}
                disabled={!selected.length || assigning}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {assigning ? '布置中…' : '生成针对性作业'}
              </button>
            </div>
          )}
        </div>
        {assignMsg && (
          <div className={`mb-3 rounded-md px-3 py-2 text-[12px] ${assignMsg.includes('失败') || assignMsg.includes('请') ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>
            {assignMsg}
          </div>
        )}
        {!data.mistakes.length ? <EmptyMistakes /> : (
          <div className="space-y-2">
            {data.mistakes.map((m, i) => {
              const id = String(m.id || '')
              const checked = selected.includes(id)
              return (
                <div
                  key={id || i}
                  onClick={onAssignMistakes ? () => toggle(id) : undefined}
                  className={`rounded-lg border p-3 transition ${onAssignMistakes ? 'cursor-pointer' : ''} ${checked ? 'border-blue-400 bg-blue-50/40' : 'border-slate-200'}`}
                >
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                    {onAssignMistakes && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(id)}
                        onClick={(e) => e.stopPropagation()}
                        className="h-3.5 w-3.5 accent-blue-600"
                        aria-label="选择这道错题"
                      />
                    )}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">{m.knowledge_point || '未标注'}</span>
                    {m.question_type && <span>{m.question_type}</span>}
                    {m.error_type && <span className="text-amber-600">{m.error_type}</span>}
                    {m.full_score ? <span className="ml-auto">得分 {m.score}/{m.full_score}</span> : null}
                  </div>
                  <div
                    className="text-[12px] leading-5 text-slate-700 [&_.katex]:text-[12px]"
                    dangerouslySetInnerHTML={{ __html: renderStem(m.stem || '') }}
                  />
                  {m.student_answer && (
                    <div className="mt-1 text-[11px] text-slate-500">学生作答：{String(m.student_answer).slice(0, 60)}</div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
