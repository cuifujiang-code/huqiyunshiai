/**
 * 质量看板 · 自愈式多智能体质检（第一阶段）
 * ------------------------------------------------------------------
 * 展示黄金测试集 10 道题在解析 / 绘图 / 排版三个智能体上的真实通过率。
 * 铁律：任何环节低于 100% 直接飘红，绝不美化。
 */
import { Fragment, useCallback, useEffect, useState } from 'react'
import DashboardHeader from '../../components/layout/DashboardHeader'
import {
  fetchQualityReport, fetchCommanderMetrics, fetchCommanderTasks, abortCommanderTask, fetchMemoryStats,
  type QualityReport, type QualityRow, type CommanderMetrics, type CommanderTask, type MemoryStats,
} from '../../lib/adminApi'

const AGENTS: Array<{ key: 'parse' | 'layout' | 'draw'; name: string; desc: string }> = [
  { key: 'parse', name: '解析智能体', desc: '选项完整 + 点睛评析≤50字' },
  { key: 'layout', name: '排版智能体', desc: '无裸奔源码 + 解答题留白' },
  { key: 'draw', name: '绘图智能体', desc: '宽高比误差<2% + GGB 拓扑 PASS' },
]

function RateCard({ name, desc, pass, total, pct }: { name: string; desc: string; pass?: number; total?: number; pct?: number | null }) {
  const isFull = pct === 100
  const noData = pct === null || pct === undefined
  return (
    <div className={`rounded-2xl border p-4 ${isFull ? 'border-emerald-300 bg-emerald-50/60' : noData ? 'border-[#E5E6EB] bg-white' : 'border-red-300 bg-red-50/60'}`}>
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-[#1D2129]">{name}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] ${isFull ? 'bg-emerald-500/15 text-[#00A870]' : noData ? 'bg-[#F2F3F5] text-[#86909C]' : 'bg-red-500/15 text-red-600'}`}>
          {isFull ? '100% 达标' : noData ? '无数据' : '未达标'}
        </span>
      </div>
      <div className={`mt-2 text-3xl font-bold ${isFull ? 'text-[#00A870]' : noData ? 'text-[#86909C]' : 'text-red-600'}`}>
        {noData ? '—' : `${pct}%`}
      </div>
      <div className="mt-1 text-xs text-[#4E5969]">
        {pass ?? 0}/{total ?? 0} 通过 · {desc}
      </div>
    </div>
  )
}

function Verdict({ v }: { v: boolean | 'skip' | null }) {
  if (v === 'skip') return <span className="rounded bg-[#F2F3F5] px-2 py-0.5 text-[11px] text-[#86909C]">跳过</span>
  if (v === null || v === undefined) return <span className="rounded bg-[#F2F3F5] px-2 py-0.5 text-[11px] text-[#86909C]">—</span>
  return v
    ? <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-[#00A870]">PASS</span>
    : <span className="rounded bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-600">FAIL</span>
}

function failReasons(row: QualityRow): string[] {
  const out: string[] = []
  for (const c of row.parse_checks || []) if (!c.pass) out.push(`解析·${c.label}：${c.detail}`)
  for (const c of row.layout_checks || []) if (!c.pass) out.push(`排版·${c.label}：${c.detail}`)
  for (const c of row.draw_checks || []) if (!c.pass) out.push(`绘图·${c.label}：${c.detail}`)
  return out
}

const NODE_LABEL: Record<string, string> = {
  execute: '执行中', qa: 'QA 质检中', fix: '修复中', done: '已交付',
  need_manual: '需人工', critical: '严重故障', aborted: '已终止', error: '异常',
}
const STAGE_LABEL: Record<string, string> = {
  thought: '反思', search: '检索', rag: 'RAG提炼', memory: '记忆命中', memory_save: '记忆沉淀',
}
const AGENT_LABEL: Record<string, string> = { parse: '解析', layout: '排版', draw: '绘图' }

export default function QualityDashboardPage() {
  const [report, setReport] = useState<QualityReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // 指挥官：大屏指标 + 任务总线
  const [metrics, setMetrics] = useState<CommanderMetrics | null>(null)
  const [tasks, setTasks] = useState<CommanderTask[]>([])
  const [memory, setMemory] = useState<MemoryStats | null>(null)
  const [openLogs, setOpenLogs] = useState<Set<string>>(new Set())
  const [aborting, setAborting] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const r = await fetchQualityReport()
      if (r.success === false) throw new Error(r.message || '加载失败')
      setReport(r)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载质量报告失败')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void load() }, [load])

  // 指挥官总线轮询（5s）
  const loadCommander = useCallback(async () => {
    try {
      const [m, t, mem] = await Promise.all([
        fetchCommanderMetrics(), fetchCommanderTasks(50), fetchMemoryStats().catch(() => null),
      ])
      if (m.success) setMetrics(m.metrics)
      if (t.success) setTasks(t.tasks)
      if (mem?.success) setMemory(mem.memory)
    } catch { /* 看板主功能不受影响 */ }
  }, [])

  useEffect(() => {
    void loadCommander()
    const timer = window.setInterval(() => { void loadCommander() }, 5000)
    return () => window.clearInterval(timer)
  }, [loadCommander])

  const handleAbort = async (taskId: string) => {
    setAborting(taskId)
    try { await abortCommanderTask(taskId); await loadCommander() }
    catch (e) { setErr(e instanceof Error ? e.message : '终止失败') }
    finally { setAborting('') }
  }

  const toggle = (id: string) => setExpanded((p) => {
    const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n
  })
  const toggleLog = (id: string) => setOpenLogs((p) => {
    const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n
  })

  const rows = report?.rows || []
  const agents = report?.agents || {}
  const overallPct = report?.total_cases ? Math.round(((report.overall_pass || 0) / report.total_cases) * 100) : 0

  return (
    <div className="min-h-screen bg-[#F5F7FA]">
      <DashboardHeader title="质量看板" subtitle="黄金测试集 · 自愈式多智能体质检（第一阶段）" />
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-[#1D2129]">黄金测试集 · 裸考数据</h1>
            <p className="mt-1 text-xs text-[#86909C]">
              10 道代表性真题（几何图 / 翻折 / 复杂公式 / 多选 / 缺图兜底）· 任何环节低于 100% 飘红
              {report?.generated_at && <span className="ml-2">最近评测：{new Date(report.generated_at).toLocaleString('zh-CN')}</span>}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => void load()} disabled={loading} className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-1.5 text-xs text-[#4E5969] hover:border-[#165DFF] disabled:opacity-40">
              {loading ? '加载中…' : '↻ 刷新'}
            </button>
          </div>
        </div>

        {err && <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-600">{err}</div>}

        {/* ── 顶部大屏：今日自动修复 / 交付达标率 ── */}
        {metrics && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-2xl border border-[#165DFF]/25 bg-gradient-to-br from-[#165DFF]/10 to-white p-4">
              <div className="text-xs text-[#4E5969]">今日自动修复 Bug</div>
              <div className="mt-1 text-4xl font-bold text-[#165DFF]">{metrics.autoFixCount}</div>
              <div className="mt-1 text-[11px] text-[#86909C]">QA 打回后 Fixer 自动重做的次数</div>
            </div>
            <div className={`rounded-2xl border p-4 ${metrics.deliveryRate === 100 ? 'border-emerald-300 bg-gradient-to-br from-emerald-50 to-white' : 'border-amber-300 bg-gradient-to-br from-amber-50 to-white'}`}>
              <div className="text-xs text-[#4E5969]">最终交付 100% 达标率</div>
              <div className={`mt-1 text-4xl font-bold ${metrics.deliveryRate === 100 ? 'text-[#00A870]' : 'text-[#D97706]'}`}>{metrics.deliveryRate}%</div>
              <div className="mt-1 text-[11px] text-[#86909C]">{metrics.success}/{metrics.totalTasks} 个任务通过质检交付</div>
            </div>
            <div className="rounded-2xl border border-[#E5E6EB] bg-white p-4">
              <div className="text-xs text-[#4E5969]">当前运行中</div>
              <div className="mt-1 text-4xl font-bold text-[#1D2129]">{metrics.running}</div>
              <div className="mt-1 text-[11px] text-[#86909C]">正在执行 / 质检 / 修复的任务</div>
            </div>
            <div className={`rounded-2xl border p-4 ${(metrics.critical || 0) > 0 ? 'border-red-500 bg-red-50/70' : 'border-[#E5E6EB] bg-white'}`}>
              <div className="text-xs text-[#4E5969]">严重故障 CRITICAL</div>
              <div className={`mt-1 text-4xl font-bold ${(metrics.critical || 0) > 0 ? 'text-red-600' : 'text-[#1D2129]'}`}>{metrics.critical || 0}</div>
              <div className="mt-1 text-[11px] text-[#86909C]">5 次深修仍不达标 · 已挂起</div>
            </div>
            <div className="rounded-2xl border border-violet-300 bg-gradient-to-br from-violet-50 to-white p-4">
              <div className="text-xs text-[#4E5969]">记忆库沉淀</div>
              <div className="mt-1 text-4xl font-bold text-violet-600">{memory?.total ?? 0}</div>
              <div className="mt-1 text-[11px] text-[#86909C]">成功经验 · 已复用 {memory?.reused ?? 0} 次</div>
            </div>
          </div>
        )}

        {/* ── 任务实时调度总线 ── */}
        <section className="rounded-2xl border border-[#E5E6EB] bg-white p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#1D2129]">任务实时调度总线</h2>
            <span className="text-[11px] text-[#86909C]">5 秒自动刷新 · 节点：执行 → QA 质检 → 修复 → 交付</span>
          </div>
          {tasks.length === 0 ? (
            <p className="py-4 text-center text-xs text-[#86909C]">暂无调度任务（跑一次评测或前端生成即可看到）</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F7F8FA] text-[#4E5969]">
                  <tr>
                    <th className="px-2 py-2 text-left">任务</th>
                    <th className="px-2 py-2 text-left">类型</th>
                    <th className="px-2 py-2 text-left">当前节点</th>
                    <th className="px-2 py-2 text-center">修复次数</th>
                    <th className="px-2 py-2 text-center">QA</th>
                    <th className="px-2 py-2 text-left">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => {
                    const nodeText = NODE_LABEL[t.node] || t.node
                    const isRunning = t.status === 'running'
                    const isBad = t.status === 'need_manual' || t.status === 'critical'
                    const open = openLogs.has(t.taskId)
                    return (
                      <Fragment key={t.taskId}>
                        <tr className={`border-t border-[#E5E6EB] ${isBad ? 'bg-red-50/40' : ''}`}>
                          <td className="px-2 py-2 font-mono text-[11px] text-[#1D2129]">
                            {t.caseId || t.taskId.slice(-8)}
                          </td>
                          <td className="px-2 py-2 text-[#4E5969]">{AGENT_LABEL[t.agentType] || t.agentType}</td>
                          <td className="px-2 py-2">
                            <span className={`rounded px-1.5 py-0.5 text-[11px] ${
                              t.status === 'success' ? 'bg-emerald-500/15 text-[#00A870]'
                                : isBad ? 'bg-red-500/15 text-red-600'
                                  : t.status === 'aborted' ? 'bg-[#F2F3F5] text-[#86909C]'
                                    : 'bg-amber-500/15 text-[#D97706]'
                            }`}>{nodeText}</span>
                          </td>
                          <td className="px-2 py-2 text-center text-[#1D2129]">{t.autoFixCount}/{t.maxFix}</td>
                          <td className="px-2 py-2 text-center">
                            {t.qaVerdict === 'PASS'
                              ? <span className="text-[#00A870]">PASS</span>
                              : t.qaVerdict === 'FAIL' ? <span className="text-red-600">FAIL</span>
                                : <span className="text-[#86909C]">—</span>}
                          </td>
                          <td className="px-2 py-2">
                            <div className="flex gap-2">
                              <button onClick={() => toggleLog(t.taskId)} className="text-[11px] text-[#165DFF] hover:underline">
                                {open ? '收起' : '思考/日志'}
                              </button>
                              {isRunning && (
                                <button
                                  onClick={() => void handleAbort(t.taskId)}
                                  disabled={aborting === t.taskId}
                                  className="text-[11px] text-red-600 hover:underline disabled:opacity-40"
                                >
                                  {aborting === t.taskId ? '终止中…' : '强制终止'}
                                </button>
                              )}
                              {isBad && (
                                <a href={`/teacher/agent-tasks`} className="text-[11px] text-[#D97706] hover:underline">人工介入</a>
                              )}
                            </div>
                          </td>
                        </tr>
                        {open && (
                          <tr className="border-t border-[#E5E6EB] bg-[#FAFBFC]">
                            <td colSpan={6} className="px-3 py-2">
                              {(t.thoughts || []).length > 0 && (
                                <div className="mb-2">
                                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-violet-600">智能体思考与抓取</div>
                                  <ul className="space-y-0.5 text-[11px] text-[#4E5969]">
                                    {(t.thoughts || []).map((th, i) => (
                                      <li key={`th${i}`}>
                                        <span className="rounded bg-violet-500/10 px-1 text-[10px] text-violet-600">{STAGE_LABEL[th.stage] || th.stage}</span>{' '}
                                        {th.message}
                                        {th.sources?.length ? <span className="ml-1 text-[10px] text-[#86909C]">（{th.sources.length} 条来源）</span> : null}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-[#86909C]">节点流转</div>
                              <ul className="space-y-0.5 text-[11px] text-[#4E5969]">
                                {t.logs.map((l, i) => (
                                  <li key={i}><span className="text-[#86909C]">[{NODE_LABEL[l.node] || l.node}]</span> {l.message}</li>
                                ))}
                              </ul>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {report && report.available === false && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-[#874D00]">
            {report.message || '尚未跑过黄金测试集'}
          </div>
        )}

        {report && report.available !== false && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {AGENTS.map((a) => {
                const r = agents[a.key] || {}
                return <RateCard key={a.key} name={a.name} desc={a.desc} pass={r.pass} total={r.total} pct={r.pct} />
              })}
            </div>

            <div className={`rounded-2xl border p-4 ${overallPct === 100 ? 'border-emerald-300 bg-emerald-50/60' : 'border-red-300 bg-red-50/40'}`}>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-[#1D2129]">全环节一次通过</span>
                <span className={`text-2xl font-bold ${overallPct === 100 ? 'text-[#00A870]' : 'text-red-600'}`}>
                  {report.overall_pass}/{report.total_cases}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#4E5969]">同一道题必须解析、绘图（如有）、排版全部 PASS 才算一次通过</p>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#E5E6EB] bg-white">
              <table className="w-full text-sm">
                <thead className="bg-[#F7F8FA] text-xs text-[#4E5969]">
                  <tr>
                    <th className="px-3 py-2 text-left">题号</th>
                    <th className="px-3 py-2 text-left">类别</th>
                    <th className="px-3 py-2 text-center">解析</th>
                    <th className="px-3 py-2 text-center">绘图</th>
                    <th className="px-3 py-2 text-center">排版</th>
                    <th className="px-3 py-2 text-left">失败原因</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const reasons = failReasons(r)
                    const hasFail = reasons.length > 0
                    const open = expanded.has(r.case_id)
                    return (
                      <Fragment key={r.case_id}>
                        <tr className={`border-t border-[#E5E6EB] ${hasFail ? 'bg-red-50/30' : ''}`}>
                          <td className="px-3 py-2 font-medium text-[#1D2129]">{r.case_id}</td>
                          <td className="px-3 py-2 text-[#4E5969]">{r.category}</td>
                          <td className="px-3 py-2 text-center"><Verdict v={r.parse} /></td>
                          <td className="px-3 py-2 text-center"><Verdict v={r.draw} /></td>
                          <td className="px-3 py-2 text-center"><Verdict v={r.layout} /></td>
                          <td className="px-3 py-2">
                            {hasFail ? (
                              <button onClick={() => toggle(r.case_id)} className="text-left text-xs text-red-600 hover:underline">
                                {open ? '收起' : `${reasons.length} 项不达标 · 展开`}
                              </button>
                            ) : <span className="text-xs text-[#00A870]">—</span>}
                          </td>
                        </tr>
                        {hasFail && open && (
                          <tr className="border-t border-[#E5E6EB] bg-red-50/50">
                            <td colSpan={6} className="px-4 py-2">
                              <ul className="space-y-1 text-xs text-[#1D2129]">
                                {reasons.map((x, i) => <li key={i} className="flex gap-1.5"><span className="text-red-500">•</span><span>{x}</span></li>)}
                              </ul>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-[#86909C]">
              跑批命令：<code className="rounded bg-[#F2F3F5] px-1.5 py-0.5">node /var/teacher-api/_eval/run_golden_eval.mjs</code>
              · 结果只读展示，页面不会自动触发评测
            </p>
          </>
        )}
      </main>
    </div>
  )
}
