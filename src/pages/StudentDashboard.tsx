import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ReactNode } from 'react'
import DashboardHeader from '../components/layout/DashboardHeader'
import ClipboardListIcon from '../components/icons/ClipboardListIcon'
import KnowledgeRadarCard from '../components/student/KnowledgeRadarCard'
import { fetchKnowledgeRadar, type RadarDimension } from '../lib/knowledgeRadarApi'
import { fetchMyTextbooks } from '../lib/studentTextbookApi'
import { useAuth } from '../context/AuthContext'
import { useMembership } from '../context/MembershipContext'

const FEATURES: {
  icon: ReactNode
  title: string
  desc: string
  path: string
  cta: string
}[] = [
  {
    icon: <span className="text-4xl">📑</span>,
    title: '试题试卷',
    desc: '浏览、预览、下载试卷资源，加入资源篮收藏',
    path: '/student/paper-resources',
    cta: '进入资源库',
  },
  {
    icon: <span className="text-4xl">📊</span>,
    title: 'AI学习诊断',
    desc: '输入考试信息，获取失分归因、薄弱知识点与提升计划',
    path: '/student/diagnosis',
    cta: '开始诊断',
  },
  {
    icon: <span className="text-4xl">🎯</span>,
    title: 'AI教育规划',
    desc: '基于年级、兴趣与目标，生成个性化培养路径与阶段性任务',
    path: '/student/planning',
    cta: '查看规划',
  },
  {
    icon: <span className="text-4xl">🎓</span>,
    title: '高考志愿填报',
    desc: '输入分数位次与选科，智能生成冲稳保志愿推荐方案',
    path: '/student/volunteer',
    cta: '开始填报',
  },
  {
    icon: <span className="text-4xl">📷</span>,
    title: '拍照搜题',
    desc: '拍照或上传题目，OCR 识别后智能搜题，优先匹配题库标准答案',
    path: '/student/photo-search',
    cta: '开始搜题',
  },
  {
    icon: <span className="text-4xl">📚</span>,
    title: '我的讲义',
    desc: '凭老师给的分享码领取讲义，在线阅读、做题，错题自动归集',
    path: '/student/my-textbooks',
    cta: '领取讲义',
  },
  {
    icon: <span className="text-4xl">🏫</span>,
    title: '我的班级',
    desc: '输入老师给的邀请码入班，自动接收班级讲义',
    path: '/student/classes',
    cta: '加入班级',
  },
  {
    icon: <ClipboardListIcon className="mx-auto h-10 w-10" />,
    title: '考试复盘',
    desc: '录入期中考成绩，AI 生成诊断分析与 4 周冲刺计划',
    path: '/student/exam-review',
    cta: '开始复盘',
  },
  {
    icon: <span className="text-4xl">👨‍👩‍👧</span>,
    title: '家长绑定',
    desc: '生成邀请码分享给家长，支持多名家长绑定同一学生账号',
    path: '/student/parent-bind',
    cta: '管理绑定',
  },
]

export default function StudentDashboard() {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const { statusLabel, usageSummary } = useMembership()

  // 知识掌握雷达：按错题聚合，登录后自动加载
  const [radar, setRadar] = useState<{ dimensions: RadarDimension[]; totalMistakes: number }>({
    dimensions: [],
    totalMistakes: 0,
  })
  const [radarLoading, setRadarLoading] = useState(false)

  // 新讲义提醒：未提交的讲义数（轻量统计，不建通知表）
  const [pendingHandouts, setPendingHandouts] = useState(0)

  const loadRadar = useCallback(async () => {
    const userId = profile?.id
    if (!userId) return
    setRadarLoading(true)
    try {
      const res = await fetchKnowledgeRadar(userId)
      if (res.success) setRadar({ dimensions: res.dimensions || [], totalMistakes: res.totalMistakes || 0 })
    } catch { /* 静默降级：不阻塞工作台 */ } finally {
      setRadarLoading(false)
    }
  }, [profile?.id])

  useEffect(() => { void loadRadar() }, [loadRadar])

  // 诊断/作业提交后回到本页，能力雷达与甘特进度自动刷新（不用手动清缓存）
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void loadRadar() }
    window.addEventListener('visibilitychange', onVisible)
    return () => window.removeEventListener('visibilitychange', onVisible)
  }, [loadRadar])

  useEffect(() => {
    const userId = profile?.id
    if (!userId) return
    let cancelled = false
    fetchMyTextbooks(userId)
      .then(items => {
        if (cancelled) return
        setPendingHandouts(items.filter(x => !x.submitted_at).length)
      })
      .catch(() => { /* 静默降级 */ })
    return () => { cancelled = true }
  }, [profile?.id])

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="学生学习中心" featureNavRole="student" />

      <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6">
        <div className="mb-8 text-center">
          <h2 className="text-2xl font-semibold text-[#1D2129] sm:text-3xl">华祺云师AI · 学生学习中心</h2>
          <p className="mt-4 text-[#4E5969]">选择以下功能开始学习</p>
          {profile && <p className="mt-2 text-sm text-[#86909C]">当前账号：{profile.phone}</p>}
          <p className="mt-1 text-sm text-[#D97706]/90">{statusLabel}</p>
          {usageSummary && (
            <p className="mt-1 text-xs text-[#86909C]">
              {usageSummary.unlimited
                ? `${usageSummary.label}：无限次`
                : `${usageSummary.label}：${usageSummary.used} / ${usageSummary.limit} 次`}
            </p>
          )}
        </div>

        {pendingHandouts > 0 && (
          <button
            onClick={() => navigate('/student/my-textbooks')}
            className="mb-6 flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-[#D97706] transition hover:bg-amber-500/20"
          >
            <span>📢</span>
            <span>你有 {pendingHandouts} 份讲义待完成，点击去练习</span>
            <span>→</span>
          </button>
        )}

        {profile && (
          <>
            <div className="mb-2 flex items-center justify-end gap-2">
              <span className="text-[11px] text-[#86909C]">每次诊断后自动更新</span>
              <button
                onClick={() => void loadRadar()}
                disabled={radarLoading}
                className="rounded-md border border-blue-500/30 px-2.5 py-1 text-[11px] text-blue-600 hover:bg-blue-50 disabled:opacity-50"
              >
                {radarLoading ? '刷新中…' : '刷新学情'}
              </button>
            </div>
            <KnowledgeRadarCard
              dimensions={radar.dimensions}
              totalMistakes={radar.totalMistakes}
              loading={radarLoading}
              onGoAnalyze={() => navigate('/student/paper-analysis')}
            />
          </>
        )}

        <div className="mt-8 grid gap-6 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <div
              key={f.path}
              className="group rounded-2xl border border-blue-500/20 bg-white/60 p-6 text-center shadow-xl shadow-blue-900/10 transition hover:-translate-y-1 hover:border-blue-400/40"
            >
              <div className="flex justify-center">{f.icon}</div>
              <h3 className="mt-4 text-lg font-semibold text-[#1D2129]">{f.title}</h3>
              <p className="mt-2 text-sm text-[#4E5969]">{f.desc}</p>
              <button
                type="button"
                onClick={() => navigate(f.path)}
                className="mt-6 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400"
              >
                {f.cta}
              </button>
            </div>
          ))}
        </div>
      </main>
    </div>
  )
}
