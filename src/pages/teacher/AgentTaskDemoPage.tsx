/**
 * 多智能体并发调度实况台
 * 一口气下发 3 个长耗时任务，验证「2 秒内全部受理 + 后台并行 + 前台不卡顿」。
 */
import React, { useEffect, useRef, useState } from 'react'
import DashboardHeader from '../../components/layout/DashboardHeader'
import {
  fetchAgentTask, isTerminal, listAgentTasks, submitAgentTask, TASK_TYPE_LABEL,
  type AgentTask, type AgentTaskType,
} from '../../lib/agentTaskApi'

const DOCX_PATH = '/var/teacher-api/_samples/立体几何中档及培优.docx'

const DEMOS: Array<{ type: AgentTaskType; title: string; desc: string; params: Record<string, any> }> = [
  {
    type: 'parse_document_lossless',
    title: '解析立体几何讲义',
    desc: '691 个 MathType 公式 + 63 道例题 + 52 张配图，OOXML 直读无损重建 Tiptap',
    params: { docx_path: DOCX_PATH, include_images: true, save_assets: true },
  },
  {
    type: 'draw_geometry_ggb',
    title: '绘制复杂 GGB 动态图',
    desc: '沿 AC 翻折的三关键帧 3D 模型，生成后必须通过视觉质检才准入库',
    params: {
      title: '翻折二面角动态演示',
      stem: '如图，△ABC 沿 AC 翻折，观察二面角随参数 θ 的连续变化。',
      keyframes: [0, 45, 90],
    },
  },
  {
    type: 'generate_study_report',
    title: '生成学情分析报告',
    desc: '真实学情优先；无绑定数据时走确定性模板，绝不编造结论',
    params: { title: '高三数学学情分析报告', student_name: '' },
  },
]

export default function AgentTaskDemoPage() {
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [acceptMs, setAcceptMs] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const idsRef = useRef<string[]>([])

  useEffect(() => {
    void listAgentTasks(20).then(setTasks).catch(() => {})
  }, [])

  useEffect(() => {
    if (!idsRef.current.length) return
    const timer = window.setInterval(() => {
      void Promise.all(idsRef.current.map((id) => fetchAgentTask(id).catch(() => null))).then((got) => {
        const fresh = got.filter(Boolean) as AgentTask[]
        setTasks((prev) => {
          const map = new Map(prev.map((t) => [t.taskId, t]))
          fresh.forEach((t) => map.set(t.taskId, t))
          return [...map.values()]
        })
      })
    }, 1200)
    return () => window.clearInterval(timer)
  }, [acceptMs])

  const dispatchAll = async () => {
    setBusy(true); setError(''); setAcceptMs(null)
    const t0 = performance.now()
    try {
      const created: AgentTask[] = []
      for (const d of DEMOS) {
        created.push(await submitAgentTask(d.type, d.params))
      }
      const ms = Math.round(performance.now() - t0)
      setAcceptMs(ms)
      idsRef.current = created.map((t) => t.taskId)
      setTasks((prev) => [...created, ...prev])
    } catch (e: any) {
      setError(e?.message || '下发失败')
    } finally {
      setBusy(false)
    }
  }

  const running = tasks.filter((t) => !isTerminal(t.status))
  const done = tasks.filter((t) => t.status === 'success')

  return (
    <div className="min-h-screen bg-[#F5F7FA]">
      <DashboardHeader title="多智能体调度实况台" subtitle="Orchestrator / Worker 分离 · 并发受理" featureNavRole="teacher" />
      <main className="mx-auto max-w-6xl px-6 py-8">
        <section className="rounded-2xl border border-[#E5E6EB] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-[#1D2129]">同时下发 3 个长耗时任务</h1>
              <p className="mt-1 text-sm text-[#86909C]">前台只写入任务表并立即返回；后台 Worker 并发执行，页面全程可交互。</p>
            </div>
            <button
              onClick={() => void dispatchAll()}
              disabled={busy}
              className="rounded-xl bg-[#165DFF] px-5 py-2.5 text-sm font-medium text-white shadow hover:bg-[#0E4FD8] disabled:opacity-60"
            >
              {busy ? '下发中…' : '🚀 一键并发下发 3 个任务'}
            </button>
          </div>
          {acceptMs !== null && (
            <div className="mt-4 rounded-xl border border-[#B7E7CF] bg-[#F0FFF7] px-4 py-3 text-sm text-[#0A7A4B]">
              ✅ 3 个任务全部受理，用时 <b>{acceptMs} ms</b>；后台 {running.length} 个进行中，前台未阻塞。
            </div>
          )}
          {error && <div className="mt-4 rounded-xl bg-[#FFF1F0] px-4 py-3 text-sm text-[#D92D20]">{error}</div>}
        </section>

        <section className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
          {DEMOS.map((d) => (
            <div key={d.type} className="rounded-2xl border border-[#E5E6EB] bg-white p-4">
              <div className="text-sm font-semibold text-[#1D2129]">{d.title}</div>
              <div className="mt-1 text-xs leading-5 text-[#86909C]">{d.desc}</div>
              <div className="mt-3 text-[11px] text-[#165DFF]">{d.type}</div>
            </div>
          ))}
        </section>

        <section className="mt-6 rounded-2xl border border-[#E5E6EB] bg-white p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#1D2129]">任务队列实况</h2>
            <span className="text-xs text-[#86909C]">完成 {done.length} / 共 {tasks.length}</span>
          </div>
          <div className="space-y-3">
            {tasks.length === 0 && <div className="py-10 text-center text-sm text-[#86909C]">尚未下发任务</div>}
            {tasks.map((t) => (
              <div key={t.taskId} className="rounded-xl border border-[#F0F1F3] bg-[#FAFBFC] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[#1D2129]">{TASK_TYPE_LABEL[t.taskType] || t.taskType}</span>
                    <code className="rounded bg-white px-1.5 py-0.5 text-[10px] text-[#86909C]">{t.taskId}</code>
                  </div>
                  <span className="text-xs" style={{ color: t.status === 'success' ? '#0A9B62' : t.status === 'failed' ? '#D92D20' : '#165DFF' }}>
                    {t.status} · {t.progress}%
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#E5E6EB]">
                  <div className="h-full rounded-full bg-[#165DFF] transition-all" style={{ width: `${Math.max(3, t.progress || 0)}%` }} />
                </div>
                <div className="mt-2 text-xs text-[#4E5969]">{t.message}</div>
                {t.result?.stats && (
                  <div className="mt-1 text-[11px] text-[#86909C]">
                    例题 {t.result.stats.examples} · 公式 {t.result.stats.formulas} · 配图 {t.result.stats.images} · 自审 {t.result.audit?.score ?? '-'}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  )
}
