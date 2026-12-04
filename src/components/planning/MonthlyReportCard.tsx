import type { MonthlyReport } from '../../types/planning'

interface Props {
  report: MonthlyReport
  role?: 'teacher' | 'parent' | 'student'
}

export default function MonthlyReportCard({ report, role = 'student' }: Props) {
  const isParent = role === 'parent'

  return (
    <div className="rounded-2xl border border-blue-500/20 bg-white/60 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#1D2129]">月度报告</h3>
          <p className="text-xs text-[#86909C]">{report.month}</p>
        </div>
        <span className="rounded-full bg-violet-500/15 px-3 py-1 text-xs text-[#722ED1]">
          {isParent ? '家长视图' : '完整视图'}
        </span>
      </div>

      {/* 核心指标 */}
      <div className="mb-4 grid grid-cols-3 gap-3">
        <MonthlyMetric label="总任务" value={report.totalTasks} />
        <MonthlyMetric label="已完成" value={report.completedTasks} color="text-[#00A870]" />
        <MonthlyMetric label="完成率" value={`${report.completionRate}%`} color="text-[#0A9FCF]" />
      </div>

      {/* 完成率大圆环 */}
      <div className="mb-5 flex items-center gap-6">
        <div className="relative h-20 w-20 shrink-0">
          <svg className="h-full w-full -rotate-90" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="42" fill="none" stroke="currentColor"
              className="text-[#1D2129]" strokeWidth="8" />
            <circle cx="50" cy="50" r="42" fill="none" stroke="currentColor"
              className={`${report.completionRate >= 60 ? 'text-[#00A870]' : 'text-[#D97706]'}`}
              strokeWidth="8" strokeLinecap="round"
              strokeDasharray={`${report.completionRate * 2.64} 264`} />
          </svg>
          <span className="absolute inset-0 flex items-center justify-center text-base font-bold text-[#0A9FCF]">
            {report.completionRate}%
          </span>
        </div>
        <div className="text-xs text-[#4E5969]">
          <p>知识点落地覆盖率：<span className="text-[#165DFF]">{report.knowledgeCoverage}%</span></p>
          <p className="mt-0.5">
            达标任务：
            <span className="text-[#00A870]">{report.standardMet}</span>
            <span className="text-[#4E5969]">/{report.standardTotal}</span>
          </p>
        </div>
      </div>

      {/* 月度进步趋势 */}
      {report.weeklyTrend && report.weeklyTrend.length > 0 && (
        <div className="mb-4">
          <h4 className="mb-2 text-xs font-medium text-[#4E5969]">月度进步趋势</h4>
          <div className="space-y-2">
            {report.weeklyTrend.map((w) => (
              <div key={w.weekLabel} className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-xs text-[#4E5969]">{w.weekLabel}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-[#F2F3F5]/60">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-500"
                    style={{ width: `${w.rate}%` }}
                  />
                </div>
                <span className="w-20 text-right text-xs text-[#86909C]">
                  {w.completed}/{w.total} ({w.rate}%)
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 分阶段进度 */}
      {report.stageProgress.length > 0 && (
        <div className="mb-4">
          <h4 className="mb-2 text-xs font-medium text-[#4E5969]">各阶段完成进度</h4>
          {report.stageProgress.map((s) => (
            <div key={s.stageName} className="mb-2 flex items-center gap-2">
              <span className="w-24 shrink-0 truncate text-xs text-[#4E5969]">{s.stageName}</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-[#F2F3F5]/60">
                <div
                  className={`h-full rounded-full ${
                    s.rate >= 80 ? 'bg-emerald-500' : s.rate >= 40 ? 'bg-amber-500' : 'bg-red-500'
                  }`}
                  style={{ width: `${s.rate}%` }}
                />
              </div>
              <span className="w-16 text-right text-xs text-[#86909C]">{s.completed}/{s.total} ({s.rate}%)</span>
            </div>
          ))}
        </div>
      )}

      {/* 智能建议 */}
      {report.suggestions.length > 0 && (
        <div className="rounded-lg border border-violet-500/20 bg-violet-500/10 p-3">
          <h4 className="mb-1.5 text-xs font-semibold text-[#722ED1]">下月重点任务建议</h4>
          <ul className="space-y-1">
            {report.suggestions.map((s, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs text-[#722ED1]/80">
                <span className="mt-0.5 text-[#722ED1]">•</span>
                {s}
              </li>
            ))}
          </ul>
        </div>
      )}

      {isParent && (
        <p className="mt-4 text-[10px] text-[#4E5969]">此报告仅供参考，详细数据请联系授课老师</p>
      )}
    </div>
  )
}

function MonthlyMetric({ label, value, color = 'text-[#165DFF]' }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="rounded-xl border border-[#E5E6EB]/40 bg-white/40 p-3 text-center">
      <p className={`text-lg font-bold ${color}`}>{value}</p>
      <p className="text-[10px] text-[#86909C]">{label}</p>
    </div>
  )
}
