import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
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
import DashboardHeader from '../components/layout/DashboardHeader'
import FeatureNav from '../components/layout/FeatureNav'
import { fetchStudentAnalytics, type StudentAnalytics } from '../lib/teacherStudentAnalyticsApi'
import { fetchTeacherClasses, type ClassItem } from '../lib/classApi'
import { useAuth } from '../context/AuthContext'
import { TEACHER_SUBJECTS, btnSecondary } from '../types/teacher'

ChartJS.register(RadialLinearScale, PointElement, LineElement, Filler, Tooltip, Legend)

/** V2 径向渐变：由内到外 青 → 蓝 → 紫，边界更清晰、层次更通透 */
function makeGradient(context: ScriptableContext<'radar'>) {
  const { chart } = context
  const { ctx, chartArea } = chart
  if (!chartArea) return 'rgba(34, 211, 238, 0.28)'
  const cx = (chartArea.left + chartArea.right) / 2
  const cy = (chartArea.top + chartArea.bottom) / 2
  const radius = Math.max(chartArea.right - chartArea.left, chartArea.bottom - chartArea.top) / 2
  const g = ctx.createRadialGradient(cx, cy, radius * 0.05, cx, cy, radius)
  g.addColorStop(0, 'rgba(34, 211, 238, 0.55)')
  g.addColorStop(0.45, 'rgba(96, 165, 250, 0.32)')
  g.addColorStop(1, 'rgba(167, 139, 250, 0.16)')
  return g
}

export default function TeacherStudentAnalyticsPage() {
  const { profile } = useAuth()
  const teacherId = profile?.id ?? ''
  const [subject, setSubject] = useState('数学')
  const [classId, setClassId] = useState('')
  const [classes, setClasses] = useState<ClassItem[]>([])
  const [data, setData] = useState<StudentAnalytics | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchStudentAnalytics(subject, classId)
      if (!res.success) {
        setError(res.message || '加载失败')
        setData(null)
      } else {
        setData(res)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [subject, classId])

  // 班级下拉：登录教师默认选中第一个班级
  useEffect(() => {
    if (!teacherId) return
    let cancelled = false
    fetchTeacherClasses(teacherId).then(list => {
      if (cancelled) return
      setClasses(list)
      setClassId(prev => prev || list[0]?.id || '')
    }).catch(() => { /* 静默降级 */ })
    return () => { cancelled = true }
  }, [teacherId])

  useEffect(() => {
    void load()
  }, [load])

  const radarData = useMemo(() => {
    const dims = data?.classRadar ?? []
    return {
      labels: dims.map((d) => d.label),
      datasets: [
        {
          label: '班级平均掌握度',
          data: dims.map((d) => d.score),
          backgroundColor: makeGradient,
          borderColor: 'rgba(167, 139, 250, 0.95)',
          borderWidth: 2.5,
          pointBackgroundColor: '#0A9FCF',
          pointBorderColor: '#F5F7FA',
          pointBorderWidth: 2,
          pointRadius: 4.5,
          pointHoverRadius: 6,
        },
      ],
    }
  }, [data])

  const radarOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: { stepSize: 25, display: false },
          // V2 极细网格线：更克制、更清晰的科技感
          grid: { color: 'rgba(148, 163, 184, 0.10)', lineWidth: 1 },
          angleLines: { color: 'rgba(148, 163, 184, 0.12)', lineWidth: 1 },
          pointLabels: { color: '#4E5969', font: { size: 11, weight: 500 } },
        },
      },
      plugins: { legend: { display: false } },
    }),
    [],
  )

  const maxWrong = Math.max(...(data?.topKnowledgePoints.map((k) => k.wrongCount) ?? [0]), 1)
  const hasData = (data?.totalMistakes ?? 0) > 0

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="学生学情监控" subtitle="班级掌握度 · 高频错题榜" />
      <FeatureNav role="teacher" />

      <main className="mx-auto max-w-[1400px] space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm text-[#4E5969]">学科</label>
          <select
            className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-2 text-sm outline-none focus:border-[#165DFF]"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          >
            {TEACHER_SUBJECTS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <label className="ml-2 text-sm text-[#4E5969]">范围</label>
          <select
            className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-2 text-sm outline-none focus:border-[#165DFF]"
            value={classId}
            onChange={(e) => setClassId(e.target.value)}
          >
            <option value="">我绑定的学生</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <button type="button" className={btnSecondary} onClick={load} disabled={loading}>
            {loading ? '刷新中…' : '刷新数据'}
          </button>
          <Link to="/teacher/analytics" className="ml-auto text-sm text-[#165DFF] hover:underline">
            题库错题统计 →
          </Link>
        </div>

        {error && (
          <p className="rounded-[8px] border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-[#F53F3F]">{error}</p>
        )}

        {loading && !data && (
          <div className="flex h-64 items-center justify-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-blue-500/30 border-t-blue-400" />
          </div>
        )}

        {data && (
          <>
            {/* 概览统计 */}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4">
                <p className="text-xs text-[#4E5969]">参与学生</p>
                <p className="mt-1 text-2xl font-semibold">{data.totalStudents}</p>
              </div>
              <div className="rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4">
                <p className="text-xs text-[#4E5969]">累计错题</p>
                <p className="mt-1 text-2xl font-semibold text-[#F53F3F]">{data.totalMistakes}</p>
              </div>
              <div className="rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4">
                <p className="text-xs text-[#4E5969]">薄弱知识点</p>
                <p className="mt-1 text-2xl font-semibold">{data.topKnowledgePoints.length}</p>
              </div>
              <div className="rounded-[10px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-4">
                <p className="text-xs text-[#4E5969]">当前学科</p>
                <p className="mt-1 text-2xl font-semibold">{subject}</p>
              </div>
            </div>

            {!hasData && (
              <div className="rounded-[12px] border border-dashed border-[#1D2129]/[0.12] bg-[#FFFFFF]/50 px-6 py-10 text-center">
                <p className="text-sm text-[#4E5969]">暂无学情数据</p>
                <p className="mt-1 text-xs text-[#86909C]">
                  学生完成「试卷批改分析」后，错题会自动归集，这里即可看到班级掌握度与高频错题榜
                </p>
              </div>
            )}

            {hasData && (
              <div className="grid gap-6 lg:grid-cols-2">
                {/* 左：班级平均掌握度雷达 */}
                <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                  <h2 className="mb-1 text-base font-semibold">班级平均掌握度</h2>
                  <p className="mb-3 text-xs text-[#4E5969]">越靠外掌握越好；凹陷处即班级共性薄弱板块</p>
                  <div className="radar-grid-bg mx-auto h-[320px] w-full max-w-[380px]">
                    <Radar data={radarData} options={radarOptions} />
                  </div>
                </section>

                {/* 右：高频错题知识点排行 */}
                <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                  <h2 className="mb-1 text-base font-semibold">高频错题知识点 TOP</h2>
                  <p className="mb-4 text-xs text-[#4E5969]">按错题频次排序，可作为讲评与家长会重点</p>
                  <div className="space-y-2.5">
                    {data.topKnowledgePoints.map((k, i) => (
                      <div key={k.knowledge_point} className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA] p-3">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className={`shrink-0 font-semibold ${i < 3 ? 'text-[#F53F3F]' : 'text-[#165DFF]'}`}>#{i + 1}</span>
                            <span className="truncate text-[#4E5969]" title={k.knowledge_point}>{k.knowledge_point}</span>
                          </span>
                          <span className="shrink-0 text-[#4E5969]">
                            {k.wrongCount} 错 · {k.studentCount} 人
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1D2129]/[0.06]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-rose-500/80 to-amber-400/70"
                            style={{ width: `${Math.max(6, Math.round((k.wrongCount / maxWrong) * 100))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {/* 学生列表 */}
            {hasData && data.students.length > 0 && (
              <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                <h2 className="mb-4 text-base font-semibold">学生掌握度概览</h2>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead>
                      <tr className="border-b border-[#1D2129]/[0.08] text-left text-xs text-[#4E5969]">
                        <th className="pb-2 font-normal">学生</th>
                        <th className="pb-2 font-normal">错题数</th>
                        <th className="pb-2 font-normal">已掌握</th>
                        <th className="pb-2 font-normal">平均掌握度</th>
                        <th className="pb-2 text-right font-normal">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.students.map((s) => (
                        <tr key={s.userId} className="border-b border-[#1D2129]/[0.04] last:border-0">
                          <td className="py-2.5 text-[#4E5969]">{s.displayName}</td>
                          <td className="py-2.5 text-[#F53F3F]">{s.mistakeCount}</td>
                          <td className="py-2.5 text-[#00A870]">{s.masteredCount}</td>
                          <td className="py-2.5">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#1D2129]/[0.06]">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400"
                                  style={{ width: `${s.avgMastery}%` }}
                                />
                              </div>
                              <span className="tabular-nums text-xs text-[#4E5969]">{s.avgMastery}%</span>
                            </div>
                          </td>
                          <td className="py-2.5 text-right">
                            <Link
                              to={`/teacher/student-detail/${s.userId}`}
                              className="rounded-md border border-[#165DFF]/30 bg-[#165DFF]/[0.06] px-2.5 py-1 text-[11px] text-[#165DFF] hover:bg-[#165DFF]/[0.12]"
                            >
                              查看详情 →
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* 讲义完成率（班级维度） */}
            {classId && data?.assignmentCompletion && (
              <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                <h3 className="text-sm font-medium text-[#1D2129]">讲义完成情况</h3>
                <p className="mt-1 text-xs text-[#4E5969]">已提交 / 分发人数，正确率按最近一次作答统计</p>
                {(data.assignmentCompletion.length === 0) ? (
                  <p className="mt-4 text-sm text-[#4E5969]">该班级还没有分发讲义</p>
                ) : (
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full min-w-[640px] text-left text-sm">
                      <thead className="text-xs text-[#4E5969]">
                        <tr className="border-b border-[#1D2129]/[0.06]">
                          <th className="pb-2 font-normal">讲义</th>
                          <th className="pb-2 font-normal">分发</th>
                          <th className="pb-2 font-normal">已提交</th>
                          <th className="pb-2 font-normal">未交</th>
                          <th className="pb-2 font-normal">正确率</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.assignmentCompletion.map((a) => (
                          <tr key={a.taskId} className="border-b border-[#1D2129]/[0.04] last:border-0">
                            <td className="py-2.5 text-[#4E5969]">{a.title}</td>
                            <td className="py-2.5 text-[#4E5969]">{a.assignedCount}</td>
                            <td className="py-2.5 text-[#00A870]">{a.submittedCount}</td>
                            <td className="py-2.5 text-[#D97706]" title={a.notSubmittedNames.join('、')}>
                              {a.notSubmittedCount}
                              {a.notSubmittedCount > 0 && <span className="ml-1 text-xs text-[#4E5969]">（悬停看名单）</span>}
                            </td>
                            <td className="py-2.5">
                              {a.accuracy === null ? <span className="text-[#4E5969]">—</span> : (
                                <div className="flex items-center gap-2">
                                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#1D2129]/[0.06]">
                                    <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400" style={{ width: `${a.accuracy}%` }} />
                                  </div>
                                  <span className="tabular-nums text-xs text-[#4E5969]">{a.accuracy}%</span>
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  )
}
