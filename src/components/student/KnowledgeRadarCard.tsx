import { useMemo } from 'react'
import { Radar } from 'react-chartjs-2'
import {
  Chart as ChartJS,
  RadialLinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip,
  Legend,
  type ScriptableContext,
} from 'chart.js'
import type { RadarDimension } from '../../lib/knowledgeRadarApi'

ChartJS.register(RadialLinearScale, PointElement, LineElement, Filler, Tooltip, Legend)

interface Props {
  dimensions: RadarDimension[]
  totalMistakes: number
  loading?: boolean
  /** 空数据时点击「去批改试卷」的回调（不传则不显示按钮） */
  onGoAnalyze?: () => void
}

/** 典型中等生的示例六维画像：用于新用户冷启动，避免"半成品感" */
const SAMPLE_DIMENSIONS: RadarDimension[] = [
  { label: '函数与导数', score: 68, wrongCount: 0, avgLostRate: null },
  { label: '三角函数', score: 74, wrongCount: 0, avgLostRate: null },
  { label: '数列', score: 58, wrongCount: 0, avgLostRate: null },
  { label: '立体几何', score: 81, wrongCount: 0, avgLostRate: null },
  { label: '解析几何', score: 52, wrongCount: 0, avgLostRate: null },
  { label: '概率统计', score: 77, wrongCount: 0, avgLostRate: null },
]

/** 径向渐变填充：中心亮青 → 外圈紫，白底上依然清晰有层次 */
function makeGradient(context: ScriptableContext<'radar'>) {
  const { chart } = context
  const { ctx, chartArea } = chart
  if (!chartArea) return 'rgba(34, 211, 238, 0.25)'
  const cx = (chartArea.left + chartArea.right) / 2
  const cy = (chartArea.top + chartArea.bottom) / 2
  const radius = Math.max(chartArea.right - chartArea.left, chartArea.bottom - chartArea.top) / 2
  const g = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius)
  g.addColorStop(0, 'rgba(34, 211, 238, 0.48)')
  g.addColorStop(0.55, 'rgba(114, 46, 209, 0.26)')
  g.addColorStop(1, 'rgba(114, 46, 209, 0.06)')
  return g
}

export default function KnowledgeRadarCard({ dimensions, totalMistakes, loading, onGoAnalyze }: Props) {
  const hasData = totalMistakes > 0
  // 无数据时渲染示例雷达（半透明），有数据用真实聚合
  const displayDims = hasData ? dimensions : SAMPLE_DIMENSIONS

  const chartData = useMemo(
    () => ({
      labels: displayDims.map((d) => d.label),
      datasets: [
        {
          label: hasData ? '掌握度' : '示例',
          data: displayDims.map((d) => d.score),
          backgroundColor: makeGradient,
          borderColor: hasData ? 'rgba(34, 211, 238, 0.92)' : 'rgba(148, 163, 184, 0.55)',
          borderWidth: 2,
          pointBackgroundColor: hasData ? '#0A9FCF' : '#4E5969',
          pointBorderColor: '#F5F7FA',
          pointHoverRadius: 6,
          pointRadius: 4,
        },
      ],
    }),
    [displayDims, hasData],
  )

  const options = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: { stepSize: 25, display: false },
          grid: { color: 'rgba(29, 33, 41, 0.07)' },
          angleLines: { color: 'rgba(29, 33, 41, 0.07)' },
          pointLabels: {
            color: '#4E5969',
            font: { size: 11 },
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(15, 23, 42, 0.95)',
          borderColor: 'rgba(96, 165, 250, 0.3)',
          borderWidth: 1,
          callbacks: {
            label: (ctx: { parsed: { r: number }; dataIndex: number }) => {
              const d = displayDims[ctx.dataIndex]
              const base = ` ${hasData ? '掌握度' : '示例值'} ${ctx.parsed.r} 分`
              return d && d.wrongCount > 0 ? `${base} · ${d.wrongCount} 道错题` : base
            },
          },
        },
      },
    }),
    [displayDims, hasData],
  )

  return (
    <section className="mt-8 rounded-2xl border border-[#E5E6EB] bg-white p-5 shadow-[0_1px_2px_rgba(29,33,41,0.03),0_4px_14px_rgba(29,33,41,0.05)]">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-base font-semibold text-[#1D2129]">知识掌握雷达</h3>
        {hasData && (
          <span className="text-xs text-[#86909C]">基于 {totalMistakes} 道错题</span>
        )}
      </div>
      <p className="mb-3 text-xs text-[#86909C]">
        按六大知识板块聚合错题，越靠外表示掌握度越高、越靠内代表越薄弱。
      </p>

      {loading && (
        <div className="flex h-[280px] items-center justify-center">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-blue-500/30 border-t-blue-400" />
        </div>
      )}

      {!loading && (
        <div className="relative">
          {/* 无数据时整体降透明度，营造"示例预览"感 */}
          <div className={`mx-auto h-[300px] w-full max-w-[360px] ${hasData ? '' : 'opacity-50'}`}>
            <Radar data={chartData} options={options} />
          </div>

          {!hasData && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="rounded-full bg-white/85 px-3 py-1 text-xs font-medium text-[#4E5969] ring-1 ring-white/10">
                示例数据 · 完成首次诊断后更新
              </span>
            </div>
          )}
        </div>
      )}

      {!loading && !hasData && (
        <div className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-blue-500/25 bg-blue-500/5 px-4 py-3 sm:flex-row sm:justify-between">
          <p className="text-xs text-[#4E5969]">
            上传第一份试卷，AI 会按你的真实错题重绘这张雷达图
          </p>
          {onGoAnalyze && (
            <button
              type="button"
              onClick={onGoAnalyze}
              className="shrink-0 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-blue-600/25 transition hover:from-blue-500 hover:to-cyan-400"
            >
              去批改试卷 →
            </button>
          )}
        </div>
      )}
    </section>
  )
}
