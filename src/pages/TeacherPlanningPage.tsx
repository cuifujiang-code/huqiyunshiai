import { useRef, useState, useEffect, useCallback, useMemo } from 'react'
import DashboardHeader from '../components/layout/DashboardHeader'
import PlanningInputPanel, { defaultEnhancedForm } from '../components/planning/PlanningInputPanel'
import PlanningPreviewPanel from '../components/planning/PlanningPreviewPanel'
import PlanningReportView from '../components/planning/PlanningReportView'
import PlanningUniversityConfirmModal from '../components/planning/PlanningUniversityConfirmModal'
import { lookupPlanningUniversity } from '../lib/planningEngineApi'
import GanttChart from '../components/planning/GanttChart'
import WeeklyReportCard from '../components/planning/WeeklyReportCard'
import MonthlyReportCard from '../components/planning/MonthlyReportCard'
import ParentBindingPanel from '../components/planning/ParentBindingPanel'
import PlanningToolkitPanel from '../components/planning/PlanningToolkitPanel'
import { printPlanningReport, exportPlanningReportPdf } from '../components/planning/PlanPrintView'
import { useAuth } from '../context/AuthContext'
import { analyzeScoreHistory } from '../lib/scoreAnalysis'
import { fetchPlanningReport } from '../lib/fetchPlanning'
import { savePlanningRecord, getTeacherPlanningRecords, deletePlanningRecord } from '../lib/planningStorage'
import {
  fetchTeacherOverview, fetchPlanRoutes, fetchGanttData,
  fetchWeeklyReport, fetchMonthlyReport,
} from '../lib/educationPlanning'
import { inferProvinceFromCity, resolvePlanningTarget } from '../lib/planningTierUtils'
import type {
  EnhancedPlanningFormData, PlanningReport, PlanRoute, GanttData,
  WeeklyReport as WeeklyReportType, MonthlyReport as MonthlyReportType,
  TeacherStudentItem, PlanRouteCode, SavedPlanningRecord,
  UniversityLookupResult,
} from '../types/planning'

type Tab = 'create' | 'overview' | 'detail' | 'reports' | 'binding' | 'archive' | 'toolkit'

export default function TeacherPlanningPage() {
  const { profile } = useAuth()
  const reportRef = useRef<HTMLDivElement>(null)

  const [tab, setTab] = useState<Tab>('create')
  const [form, setForm] = useState<EnhancedPlanningFormData>(defaultEnhancedForm)
  const [report, setReport] = useState<PlanningReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [isWarning, setIsWarning] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  // 新系统状态
  const [routes, setRoutes] = useState<PlanRoute[]>([])
  const [overviewStudents, setOverviewStudents] = useState<TeacherStudentItem[]>([])
  const [classAvgRate, setClassAvgRate] = useState(0)
  const [weakStudents, setWeakStudents] = useState<{ studentName: string; progressPercent: number; planTitle: string }[]>([])
  const [ganttData, setGanttData] = useState<GanttData | null>(null)
  const [weeklyReport, setWeeklyReport] = useState<WeeklyReportType | null>(null)
  const [monthlyReport, setMonthlyReport] = useState<MonthlyReportType | null>(null)
  const [selectedStudentPlanId, setSelectedStudentPlanId] = useState<string | null>(null)

  // 归档状态
  const [archiveViewingRecord, setArchiveViewingRecord] = useState<SavedPlanningRecord | null>(null)

  const [universityLookup, setUniversityLookup] = useState<UniversityLookupResult | null>(null)
  const [showUniversityConfirm, setShowUniversityConfirm] = useState(false)
  const [confirmMajor, setConfirmMajor] = useState('通用')

  const archiveRecords = useMemo(() => {
    try { return getTeacherPlanningRecords(profile?.id) }
    catch { return []; }
  }, [profile?.id])

  useEffect(() => {
    fetchPlanRoutes().then((r) => { if (r.success) setRoutes(r.routes) }).catch(() => {})
  }, [])

  const loadOverview = useCallback(async () => {
    if (!profile?.id) return
    try {
      const res = await fetchTeacherOverview(profile.id)
      if (res.success) {
        setOverviewStudents(res.students || [])
        setClassAvgRate(res.classAvgRate)
        setWeakStudents(res.weakStudents || [])
      }
    } catch { /* 静默 */ }
  }, [profile?.id])

  useEffect(() => {
    if (tab === 'overview') loadOverview()
  }, [tab, loadOverview])

  const loadStudentDetail = useCallback(async (student: TeacherStudentItem) => {
    setSelectedStudentPlanId(student.planId)
    setTab('detail')
    try {
      const [ganttRes, weeklyRes, monthlyRes] = await Promise.all([
        fetchGanttData(student.planId),
        fetchWeeklyReport({ studentId: student.studentId, planId: student.planId }),
        fetchMonthlyReport({ studentId: student.studentId, planId: student.planId }),
      ])
      if (ganttRes.success) setGanttData(ganttRes.gantt)
      if (weeklyRes.success) setWeeklyReport(weeklyRes.report)
      if (monthlyRes.success) setMonthlyReport(monthlyRes.report)
    } catch { /* 静默 */ }
  }, [])

  const buildPayload = (confirmed?: UniversityLookupResult, activeForm = form) => {
    const scoreAnalysis = analyzeScoreHistory(activeForm.scoreHistory, activeForm.electiveSubjects)
    return {
      studentName: activeForm.studentName,
      grade: activeForm.grade,
      city: activeForm.city,
      householdType: activeForm.householdType,
      hollandScores: activeForm.hollandScores,
      competencyScore: activeForm.competencyScore,
      mainSubjectScores: activeForm.mainSubjectScores,
      electiveSubjectScores: activeForm.electiveSubjectScores,
      familyBudget: activeForm.familyBudget,
      parentEducation: activeForm.parentEducation,
      identityResources: activeForm.identityResources,
      targetTierLevel: activeForm.targetTierLevel,
      specialTalents: activeForm.specialTalents,
      primaryGoal: activeForm.primaryGoal,
      targetMajorIntent: activeForm.targetMajorIntent,
      goalDirections: activeForm.goalDirections,
      scoreLevel: activeForm.scoreLevel,
      interests: activeForm.interests,
      parentExpectations: activeForm.parentExpectations,
      specialNotes: activeForm.specialNotes,
      createdByRole: 'teacher' as const,
      targetUniversity: confirmed?.university || resolvePlanningTarget(activeForm),
      targetMajor: confirmMajor || confirmed?.major || activeForm.targetMajorIntent || '通用',
      confirmedUniversityData: confirmed,
      _enhanced: {
        gender: activeForm.gender,
        birthDate: activeForm.birthDate,
        schoolInfo: activeForm.schoolInfo,
        ranking: activeForm.ranking,
        targetSchools: activeForm.targetSchools,
        subjectScores: activeForm.subjectScores,
        specialties: activeForm.specialties,
        examDataRef: activeForm.examDataRef,
        academicTerm: activeForm.academicTerm,
        electiveSubjects: activeForm.electiveSubjects,
        scoreHistory: activeForm.scoreHistory,
        scoreAnalysis,
        targetMajor: confirmMajor || confirmed?.major || activeForm.targetMajorIntent || '通用',
        hollandScores: activeForm.hollandScores,
        competencyScore: activeForm.competencyScore,
        familyBudget: activeForm.familyBudget,
        parentEducation: activeForm.parentEducation,
        identityResources: activeForm.identityResources,
        specialTalents: activeForm.specialTalents,
        primaryGoal: activeForm.primaryGoal,
        targetTierLevel: activeForm.targetTierLevel,
        mainSubjectScores: activeForm.mainSubjectScores,
        electiveSubjectScores: activeForm.electiveSubjectScores,
      },
    }
  }

  const runGenerate = async (confirmed?: UniversityLookupResult, activeForm = form) => {
    setLoading(true)
    setMessage(null)
    setIsWarning(false)
    setSaved(false)
    try {
      const data = await fetchPlanningReport(buildPayload(confirmed))
      if (!data.report) {
        setMessage(data.message ?? '规划生成失败')
        setIsWarning(true)
        return
      }
      setReport(data.report)
      setIsWarning(!!data.isMockFallback)
      setMessage(data.message ?? '教育规划方案生成成功')
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '规划方案生成失败')
      setIsWarning(true)
    } finally {
      setLoading(false)
      setShowUniversityConfirm(false)
    }
  }

  const handleGenerate = async (finalForm?: EnhancedPlanningFormData) => {
    const activeForm = finalForm ?? form
    if (finalForm) setForm(finalForm)

    if (!activeForm.studentName.trim()) { setMessage('请填写学生姓名'); setIsWarning(true); return }
    const targetUni = resolvePlanningTarget(activeForm)
    const province =
      activeForm.schoolInfo.province?.trim() ||
      inferProvinceFromCity(activeForm.city || activeForm.schoolInfo.city || '')
    const major = activeForm.targetMajorIntent?.trim() || confirmMajor || '通用'

    if (!targetUni) {
      setMessage('请选择期望院校层次')
      setIsWarning(true)
      return
    }
    if (!province) {
      setMessage('请填写所在城市（需包含省份信息，如：浙江金华）')
      setIsWarning(true)
      return
    }

    setMessage(null)
    setIsWarning(false)

    const lookupRes = await lookupPlanningUniversity({
      targetUniversity: targetUni,
      province,
      major,
    })

    // 层级标签或层级估算模式：展示估算确认后生成；检索失败则仍尝试生成（后端降级）
    if (lookupRes.lookup?.matched) {
      setUniversityLookup(lookupRes.lookup)
      setConfirmMajor(lookupRes.lookup.major || major || '通用')
      setShowUniversityConfirm(true)
      return
    }

    runGenerate(undefined, activeForm)
  }

  const handleConfirmUniversityAndGenerate = () => {
    if (!universityLookup) return
    runGenerate(universityLookup)
  }

  const handleExportPdf = () => {
    if (!report) return
    setExporting(true)
    try {
      exportPlanningReportPdf({ ...form, createdByRole: 'teacher' }, report)
      setMessage('已打开打印窗口，请选择"另存为 PDF"完成导出')
      setIsWarning(false)
    } catch {
      setMessage('PDF 导出失败，请允许浏览器弹出窗口后重试')
      setIsWarning(true)
    } finally {
      setExporting(false)
    }
  }

  const handleSave = () => {
    if (!report) return
    setSaving(true)
    try {
      savePlanningRecord({
        form: { ...form, createdByRole: 'teacher' },
        report,
        createdBy: 'teacher',
        creatorUserId: profile?.id,
      })
      setSaved(true)
      setMessage('规划方案已保存，学生可在学生端查看')
      setIsWarning(false)
    } finally { setSaving(false) }
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="AI教育规划 · 教师工作台" featureNavRole="teacher" />

      {showUniversityConfirm && universityLookup && (
        <PlanningUniversityConfirmModal
          lookup={universityLookup}
          targetMajor={confirmMajor}
          onMajorChange={setConfirmMajor}
          onConfirm={handleConfirmUniversityAndGenerate}
          onCancel={() => {
            setShowUniversityConfirm(false)
            setUniversityLookup(null)
          }}
          loading={loading}
        />
      )}

      <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6 sm:py-6">
        {/* Tab 导航 */}
        <div className="mb-6 flex flex-wrap gap-2">
          <TabBtn active={tab === 'create'} onClick={() => setTab('create')}>新建规划</TabBtn>
          <TabBtn active={tab === 'overview'} onClick={() => { setTab('overview'); loadOverview() }}>全班概览</TabBtn>
          {selectedStudentPlanId && (
            <TabBtn active={tab === 'detail'} onClick={() => setTab('detail')}>学生详情</TabBtn>
          )}
          <TabBtn active={tab === 'reports'} onClick={() => setTab('reports')}>报表中心</TabBtn>
          <TabBtn active={tab === 'binding'} onClick={() => setTab('binding')}>家校管理</TabBtn>
          <TabBtn active={tab === 'archive'} onClick={() => { setTab('archive'); setArchiveViewingRecord(null) }}>
            规划归档
            {archiveRecords.length > 0 && <span className="ml-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#165DFF]/30 px-1.5 text-xs">{archiveRecords.length}</span>}
          </TabBtn>
          <TabBtn active={tab === 'toolkit'} onClick={() => setTab('toolkit')}>
            <span className="inline-flex items-center gap-1.5">
              <WrenchIcon className={tab === 'toolkit' ? 'text-[#1D2129]' : 'text-current'} />
              规划工具箱
            </span>
          </TabBtn>
        </div>

        {/* Tab: 创建规划 */}
        {tab === 'create' && (
          <div className="flex flex-col gap-6 lg:flex-row lg:items-stretch">
            <div className="w-full lg:w-[45%] lg:shrink-0">
              <PlanningInputPanel
                form={form}
                loading={loading}
                onChange={setForm}
                onGenerate={handleGenerate}
                showStudentName={true}
              />
            </div>
            <div className="w-full lg:w-[55%]">
              <PlanningPreviewPanel
                report={report} loading={loading} message={message} isWarning={isWarning}
                reportRef={reportRef} onExportPdf={handleExportPdf} onSave={handleSave}
                exporting={exporting} saving={saving} saved={saved}
              />
            </div>
          </div>
        )}

        {/* Tab: 全班概览 */}
        {tab === 'overview' && (
          <div className="space-y-6">
            {/* 班级总览卡片 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <OverviewCard label="学生总数" value={overviewStudents.length} color="text-[#165DFF]" />
              <OverviewCard label="班级平均完成率" value={`${classAvgRate}%`} color="text-[#00B42A]" />
              <OverviewCard label="薄弱学生" value={weakStudents.length} color="text-[#EF4444]" warn={weakStudents.length > 0} />
            </div>

            {/* 薄弱学生预警 */}
            {weakStudents.length > 0 && (
              <div className="rounded-[12px] border border-[#EF4444]/20 bg-[#EF4444]/10 p-4">
                <h3 className="mb-2 text-sm font-semibold text-[#EF4444]">需要重点关注的学生</h3>
                {weakStudents.map((w, i) => (
                  <div key={i} className="mb-1 flex items-center justify-between rounded-[8px] bg-[#FFFFFF] px-3 py-2">
                    <div>
                      <span className="text-sm text-[#1D2129]">{w.studentName}</span>
                      <span className="ml-2 text-xs text-[#4E5969]">{w.planTitle}</span>
                    </div>
                    <span className="rounded-full bg-[#EF4444]/20 px-2 py-0.5 text-xs text-[#EF4444]">{w.progressPercent}%</span>
                  </div>
                ))}
              </div>
            )}

            {/* 学生列表 */}
            {overviewStudents.length > 0 ? (
              <div className="rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-5">
                <h3 className="mb-3 text-sm font-semibold text-[#1D2129]">全班学生规划执行情况</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-[#1D2129]/[0.06] text-left text-[#4E5969]">
                        <th className="pb-2 pr-4 font-medium">学生</th>
                        <th className="pb-2 pr-4 font-medium">规划标题</th>
                        <th className="pb-2 pr-4 font-medium">路线</th>
                        <th className="pb-2 pr-4 font-medium text-center">任务完成</th>
                        <th className="pb-2 pr-4 font-medium text-center">进度</th>
                        <th className="pb-2 font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overviewStudents.map((s) => (
                        <tr key={s.planId} className="border-b border-[#1D2129]/[0.04] hover:bg-[#1D2129]/[0.03]">
                          <td className="py-2 pr-4 text-[#1D2129]">{s.studentName}</td>
                          <td className="py-2 pr-4 text-[#4E5969] max-w-[200px] truncate">{s.planTitle}</td>
                          <td className="py-2 pr-4">
                            <span className="rounded-full bg-[#1D2129]/[0.05] px-2 py-0.5 text-[10px] text-[#4E5969]">
                              {routes.find((r) => r.route_code === s.routeName)?.route_name || s.routeName}
                            </span>
                          </td>
                          <td className="py-2 pr-4 text-center text-[#1D2129]">
                            {s.completedTasks}/{s.totalTasks}
                          </td>
                          <td className="py-2 pr-4 text-center">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#1D2129]/[0.06]">
                                <div
                                  className={`h-full rounded-full ${s.progressPercent >= 60 ? 'bg-[#00B42A]' : s.progressPercent >= 30 ? 'bg-[#D97706]' : 'bg-[#EF4444]'}`}
                                  style={{ width: `${s.progressPercent}%` }}
                                />
                              </div>
                              <span className={s.progressPercent < 40 ? 'text-[#EF4444]' : 'text-[#4E5969]'}>
                                {s.progressPercent}%
                              </span>
                            </div>
                          </td>
                          <td className="py-2">
                            <button
                              type="button" onClick={() => loadStudentDetail(s)}
                              className="rounded-[6px] border border-[#165DFF]/30 px-2 py-0.5 text-[10px] text-[#165DFF] hover:bg-[#165DFF]/10"
                            >
                              查看
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-12 text-center">
                <p className="text-sm text-[#4E5969]">暂无学生规划数据</p>
                <p className="mt-2 text-xs text-[#4E5969]">请先为学生生成规划方案</p>
                <button
                  type="button"
                  onClick={() => setTab('create')}
                  className="mt-4 inline-flex items-center rounded-[8px] bg-[#165DFF] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#165DFF]"
                >
                  去创建规划
                </button>
              </div>
            )}
          </div>
        )}

        {/* Tab: 学生详情 */}
        {tab === 'detail' && (
          <div className="space-y-6">
            {ganttData ? (
              <>
                <GanttChart ganttData={ganttData} readOnly={false}
                  onTaskClick={(taskId) => console.log('Edit task:', taskId)} />
                {weeklyReport && <WeeklyReportCard report={weeklyReport} role="teacher" onEditTask={(id) => console.log('Edit:', id)} />}
                {monthlyReport && <MonthlyReportCard report={monthlyReport} role="teacher" />}
              </>
            ) : (
              <div className="flex items-center justify-center rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-12 text-sm text-[#4E5969]">
                加载中…
              </div>
            )}
          </div>
        )}

        {/* Tab: 报表中心 */}
        {tab === 'reports' && (
          <div className="space-y-6">
            {weeklyReport ? (
              <WeeklyReportCard report={weeklyReport} role="teacher" />
            ) : (
              <div className="flex flex-col items-center justify-center rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-12 text-center">
                <p className="text-sm text-[#4E5969]">请先从全班概览中选择学生查看报表</p>
                <button
                  type="button"
                  onClick={() => setTab('overview')}
                  className="mt-4 inline-flex items-center rounded-[8px] bg-[#165DFF] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#165DFF]"
                >
                  前往全班概览
                </button>
              </div>
            )}
            {monthlyReport && <MonthlyReportCard report={monthlyReport} role="teacher" />}
          </div>
        )}

        {/* Tab: 家校管理 */}
        {tab === 'binding' && profile?.id && (
          <div className="mx-auto max-w-lg">
            <ParentBindingPanel userId={profile.id} role="teacher" />
          </div>
        )}

        {/* Tab: 规划归档 */}
        {tab === 'archive' && (
          <div className="flex flex-col gap-6 lg:flex-row">
            {/* 左侧：归档列表 */}
            <div className="w-full space-y-3 lg:w-[38%] lg:shrink-0">
              <h2 className="text-sm font-medium text-[#4E5969]">所有已生成的规划方案 · 按时间排序</h2>

              {archiveRecords.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-12 text-center">
                  <svg className="mb-3 h-12 w-12 text-[#4E5969]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
                  </svg>
                  <p className="text-sm text-[#4E5969]">暂无归档方案</p>
                  <p className="mt-2 text-xs text-[#4E5969]">请先为学生生成规划方案并保存</p>
                  <button
                    type="button"
                    onClick={() => setTab('create')}
                    className="mt-4 inline-flex items-center rounded-[8px] bg-[#165DFF] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#165DFF]"
                  >
                    去创建规划
                  </button>
                </div>
              ) : (
                archiveRecords.map((record) => (
                  <div key={record.id}
                    className={`rounded-[12px] border p-4 transition ${
                      archiveViewingRecord?.id === record.id
                        ? 'border-[#165DFF]/40 bg-[#165DFF]/8'
                        : 'border-[#1D2129]/[0.06] bg-[#FFFFFF] hover:border-[#165DFF]/20'
                    }`}
                  >
                    <div className="mb-3 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#1D2129]">{record.report.title}</p>
                        <p className="mt-1 text-xs text-[#4E5969]">
                          {record.studentName} · {record.form.grade || record.report.studentProfile?.grade || '-'}
                        </p>
                        <p className="text-[10px] text-[#5A6275]">
                          {new Date(record.createdAt).toLocaleDateString('zh-CN', {
                            year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
                          })}
                        </p>
                      </div>
                    </div>
                    {/* 目标标签 */}
                    <div className="mb-3 flex flex-wrap gap-1.5">
                      {(record.form.goalDirections || record.report.studentProfile?.goalDirections || []).slice(0, 3).map((g) => (
                        <span key={g} className="rounded-full bg-[#165DFF]/15 px-2 py-0.5 text-[10px] text-[#165DFF]">{g}</span>
                      ))}
                      {record.report.phaseTasks && (
                        <span className="rounded-full bg-[#1D2129]/[0.05] px-2 py-0.5 text-[10px] text-[#4E5969]">
                          {record.report.phaseTasks.length}个阶段
                        </span>
                      )}
                    </div>
                    {/* 操作按钮 */}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setArchiveViewingRecord(archiveViewingRecord?.id === record.id ? null : record)}
                        className="flex-1 rounded-[8px] border border-[#165DFF]/30 px-3 py-1.5 text-xs font-medium text-[#165DFF] transition hover:bg-[#165DFF]/10"
                      >
                        {archiveViewingRecord?.id === record.id ? '收起详情' : '查看详情'}
                      </button>
                      <button
                        type="button"
                        onClick={() => printPlanningReport(record)}
                        className="flex-1 rounded-[8px] bg-[#165DFF] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#165DFF]"
                      >
                        导出PDF
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* 右侧：详情预览 */}
            <div className="w-full lg:w-[62%]">
              {archiveViewingRecord ? (
                <div className="rounded-[12px] border border-[#165DFF]/20 bg-[#FFFFFF] p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-lg font-semibold text-[#1D2129]">{archiveViewingRecord.report.title}</h2>
                      <p className="text-xs text-[#4E5969]">
                        {archiveViewingRecord.studentName} · {new Date(archiveViewingRecord.createdAt).toLocaleDateString('zh-CN')}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => printPlanningReport(archiveViewingRecord)}
                        className="rounded-[8px] bg-[#00B42A] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#00A870]"
                      >
                        导出PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => setArchiveViewingRecord(null)}
                        className="rounded-[8px] border border-[#1D2129]/[0.12] px-3 py-1.5 text-xs text-[#4E5969] transition hover:text-[#1D2129]"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                  {/* 进度统计条 */}
                  {archiveViewingRecord.report.phaseTasks && (
                    <div className="mb-4">
                      <div className="mb-1 flex items-center justify-between text-xs text-[#4E5969]">
                        <span>阶段数：{archiveViewingRecord.report.phaseTasks.length}</span>
                        <span>里程碑：{archiveViewingRecord.report.milestones?.length || 0}个</span>
                        <span>风险提示：{archiveViewingRecord.report.risks?.length || 0}条</span>
                      </div>
                    </div>
                  )}
                  <div className="max-h-[calc(100vh-280px)] overflow-y-auto pr-1">
                    <PlanningReportView report={archiveViewingRecord.report} readOnly />
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[400px] flex-col items-center justify-center rounded-[12px] border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-12 text-center">
                  <svg className="mb-3 h-12 w-12 text-[#4E5969]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <p className="text-sm text-[#4E5969]">请从左侧选择一条规划方案</p>
                  <p className="mt-2 text-xs text-[#5A6275]">点击"查看详情"按钮可预览完整报告</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab: 规划工具箱 */}
        {tab === 'toolkit' && <PlanningToolkitPanel />}
      </main>
    </div>
  )
}

function OverviewCard({ label, value, color, warn }: { label: string; value: string | number; color: string; warn?: boolean }) {
  return (
    <div className={`rounded-[12px] border p-5 text-center ${warn ? 'border-[#EF4444]/30 bg-[#EF4444]/5' : 'border-[#1D2129]/[0.06] bg-[#FFFFFF]'}`}>
      <p className={`text-3xl font-bold ${color}`}>{value}</p>
      <p className="mt-1 text-xs text-[#4E5969]">{label}</p>
    </div>
  )
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-[10px] px-4 py-2 text-sm font-medium transition ${
        active
          ? 'bg-[#165DFF] text-white'
          : 'bg-[#FFFFFF] text-[#4E5969] hover:text-[#1D2129] hover:bg-[#F7F9FC]'
      }`}
    >
      {children}
    </button>
  )
}

function WrenchIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={`h-4 w-4 ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"
      />
    </svg>
  )
}
