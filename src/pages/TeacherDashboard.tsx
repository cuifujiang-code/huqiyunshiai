import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useMembership } from '../context/MembershipContext'
import { useWallet } from '../context/WalletContext'
import { getFeatureUsage, type FeatureKey } from '../lib/featureUsage'
import { fetchAnalyticsDashboard } from '../lib/teacherApi'
import { fetchPapers } from '../lib/paperApi'
import Logo from '../components/Logo'
import NotificationBell from '../components/layout/NotificationBell'

/** 快捷操作按钮定义 */
const QUICK_ACTIONS = [
  { label: '新建组卷', path: '/teacher/exam-builder' },
  { label: '批量拆题', path: '/teacher/batch-upload' },
  { label: '新建备课', path: '/teacher/lesson-prep' },
  { label: '快速导出PDF', path: '/teacher/exam' },
] as const

/** ★ 高频主打（视觉权重最高：组卷 / 出卷 / 题库 / 试卷） */
const PRIMARY_CARDS = [
  {
    icon: '🧠', accent: 'from-blue-500/20 to-cyan-500/5',
    title: 'AI智能出题',
    desc: '按需自定义题型、难度，一键生成试卷',
    path: '/teacher/exam',
    badge: (stats: DashboardStats) => (stats.paperCount != null ? `试卷 ${stats.paperCount} 套` : '按需生成试卷'),
  },
  {
    icon: '📄', accent: 'from-indigo-500/20 to-blue-500/5',
    title: '智能组卷',
    desc: '从题库选题，一键合成标准试卷',
    path: '/teacher/exam-builder',
    badge: () => '从题库一键合成',
  },
  {
    icon: '📚', accent: 'from-violet-500/20 to-indigo-500/5',
    title: '我的题库',
    desc: '管理所有自建试题，支持 PDF 批量导入',
    path: '/teacher/question-bank',
    badge: (stats: DashboardStats) => (stats.questionCount != null ? `题库 ${stats.questionCount} 道试题` : '我的自建题库'),
  },
  {
    icon: '🌐', accent: 'from-emerald-500/20 to-teal-500/5',
    title: '教研资源库',
    desc: '共享优质资料，下载积分 80% 归作者',
    path: '/teacher/resources',
    badge: () => 'UGC 生态 · 下载分账',
  },
]

/** ★ 低频工具（视觉权重收敛：批量拆题 / 我的空间 / 学情 / 班级） */
const SECONDARY_CARDS = [
  { icon: '📥', title: '批量拆题', desc: 'PDF 试卷自动拆题入库', path: '/teacher/batch-upload' },
  { icon: '👤', title: '我的空间', desc: '上传记录、审核状态与收益分成', path: '/teacher/my-space' },
  { icon: '📑', title: '试题试卷', desc: '内置试卷资源库浏览与下载', path: '/teacher/paper-resources' },
  { icon: '🏫', title: '我的班级', desc: '班级与学生管理', path: '/teacher/classes' },
]

/** 工作台真实统计（null = 接口不可用 / 未加载，绝不展示假数字） */
interface DashboardStats {
  questionCount: number | null
  paperCount: number | null
}

/** 左下：备课出书专区 */
const LESSON_BOOK_CARDS = [
  { icon: '📋', title: '智能备课', desc: '从题库选题或 AI 生成，保存备课方案', path: '/teacher/lesson-prep', usageKey: 'lesson' as FeatureKey },
  { icon: '📖', title: '讲义制作', desc: '四种模式含自定义模板，封面/目录/页眉页脚', path: '/teacher/handout-builder', usageKey: 'handout' as FeatureKey },
  { icon: '📕', title: '教辅出书', desc: '题库批量选题、知识网络图、统一排版导出', path: '/teacher/book-builder', usageKey: 'book' as FeatureKey },
  { icon: '📗', title: '教辅书工坊', desc: '上传讲义，AI 拆解知识点并导出原生公式 Word', path: '/teacher/textbook-workshop', usageKey: 'book' as FeatureKey },
]

/** 右下：学情规划专区 */
const PLANNING_CARDS = [
  {
    icon: '🎓',
    title: '学生学习规划',
    desc: '制定个性化培养路径与阶段目标',
    path: '/teacher/planning',
  },
  {
    icon: '📈',
    title: '学习进度追踪',
    desc: '跟踪学生学习任务的完成情况',
    path: '/teacher/student-progress',
  },
]

export default function TeacherDashboard() {
  const navigate = useNavigate()
  const { profile, signOut } = useAuth()
  const { statusLabel } = useMembership()
  const { wallet } = useWallet()
  const [usage, setUsage] = useState<Record<string, number>>({})
  const [stats, setStats] = useState<DashboardStats>({ questionCount: null, paperCount: null })
  const [showOnboarding, setShowOnboarding] = useState(false)

  useEffect(() => {
    if (profile?.id) setUsage(getFeatureUsage(profile.id))
  }, [profile?.id])

  // 真实统计：题库数（analytics/dashboard）+ 试卷数（papers）。接口失败保持 null，不展示假数字。
  useEffect(() => {
    const teacherId = profile?.id
    if (!teacherId) return
    let cancelled = false
    ;(async () => {
      const next: DashboardStats = { questionCount: null, paperCount: null }
      try {
        const dashboard = await fetchAnalyticsDashboard(teacherId)
        if (!cancelled && typeof dashboard?.total_questions === 'number') {
          next.questionCount = dashboard.total_questions
        }
      } catch {
        /* 接口不可用：保持 null */
      }
      try {
        const papers = await fetchPapers(teacherId, { page: 1, pageSize: 1 })
        if (!cancelled && typeof papers?.total === 'number') {
          next.paperCount = papers.total
        }
      } catch {
        /* 接口不可用：保持 null */
      }
      if (!cancelled) setStats(next)
    })()
    return () => { cancelled = true }
  }, [profile?.id])

  // 首次进入弹出新手提示（每会话一次）
  useEffect(() => {
    const seen = sessionStorage.getItem('dashboard_onboarding_seen')
    if (!seen) {
      setShowOnboarding(true)
      sessionStorage.setItem('dashboard_onboarding_seen', '1')
    }
  }, [])

  const handleSignOut = async () => {
    await signOut()
    navigate('/login', { replace: true })
  }

  const displayName = profile?.name || profile?.email?.split('@')[0] || '管理员'
  const roleLabel = profile?.role === 'admin' ? '管理员' : '教师'

  return (
    <div className="min-h-screen text-[#1D2129]" style={{ backgroundColor: '#F5F7FA' }}>
      {/* ========== 顶部通栏 ========== */}
      <header className="border-b border-[#1D2129]/[0.06]" style={{ backgroundColor: '#F5F7FA' }}>
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
          {/* 左：LOGO */}
          <div className="flex items-center gap-2 shrink-0">
            <Logo size="sm" />
          </div>

          {/* 中：4 个快捷悬浮按钮（小屏换行并可横滑，避免挤压） */}
          <div className="order-3 -mx-1 flex w-full items-center gap-2 overflow-x-auto px-1 sm:order-none sm:mx-0 sm:w-auto sm:overflow-visible sm:px-0">
            {QUICK_ACTIONS.map((act) => (
              <button
                key={act.path}
                type="button"
                onClick={() => navigate(act.path)}
                className="btn-brand shrink-0 whitespace-nowrap text-[13px] px-4 py-2"
              >
                {act.label}
              </button>
            ))}
          </div>

          {/* 右：通知 + 账号 + 会员 + 退出（账号名小屏隐藏） */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {profile && <NotificationBell />}
            <span className="hidden text-sm text-[#4E5969] sm:inline">
              {displayName}
              <span className="ml-1 text-xs text-[#165DFF]">({roleLabel})</span>
            </span>
            <button
              type="button"
              onClick={() => navigate('/wallet-center')}
              title="查看积分明细与充值"
              className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-normal transition hover:text-[#4E5969] ${
                (wallet?.balance ?? 999) < 20 ? 'text-[#F53F3F]' : 'text-[#86909C]'
              }`}
            >
              积分 {wallet?.balance ?? '—'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/member-center')}
              className="text-xs text-[#86909C] transition hover:text-[#165DFF]"
            >
              会员
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="text-xs text-[#86909C] transition hover:text-[#4E5969]"
            >
              退出
            </button>
          </div>
        </div>
      </header>

      {/* ========== 新手提示 ========== */}
      {showOnboarding && (
        <div className="mx-auto mt-3 max-w-6xl px-5">
          <div className="onboarding-tip flex items-center justify-between">
            <span>👋 欢迎使用教师工作台！点击任意卡片快速进入功能模块</span>
            <button
              type="button"
              onClick={() => setShowOnboarding(false)}
              className="ml-3 text-[#1D2129]/70 hover:text-[#165DFF] text-xs"
            >
              ✕ 知道了
            </button>
          </div>
        </div>
      )}

      {/* ========== 主体区域 ========== */}
      <main className="mx-auto max-w-6xl px-5 py-8 page-enter">
        {/* --- ★ 高频主打区：4 张大卡，视觉权重最高 --- */}
        <div className="mb-3 flex items-center gap-2">
          <span className="h-4 w-1 rounded-full bg-[#165DFF]" />
          <h2 className="text-sm font-semibold text-[#4E5969]">常用功能</h2>
          <span className="text-[11px] text-[#86909C]">组卷 · 出卷 · 题库，一步直达</span>
        </div>
        <section className="mb-9">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {PRIMARY_CARDS.map((card) => (
              <button
                key={card.path}
                type="button"
                onClick={() => navigate(card.path)}
                className="card-lift group relative flex min-h-[210px] flex-col items-start justify-between overflow-hidden p-7 text-left cursor-pointer"
              >
                {/* 顶部柔和渐变光晕 */}
                <span className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${card.accent} opacity-90`} />
                <span className="relative text-5xl mb-5 transition-transform duration-300 group-hover:scale-110">{card.icon}</span>
                <span className="relative w-full">
                  <span className="block text-xl font-bold text-[#1D2129] mb-1.5">{card.title}</span>
                  <span className="block text-sm text-[#4E5969] leading-relaxed mb-3">{card.desc}</span>
                  <span className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#165DFF]">{card.badge(stats)}</span>
                    <span className="text-[#165DFF] text-lg transition-transform duration-300 group-hover:translate-x-1">→</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* --- ★ 低频工具区：小卡横排，视觉权重收敛 --- */}
        <div className="mb-3 flex items-center gap-2">
          <span className="h-3.5 w-1 rounded-full bg-[#E5E6EB]" />
          <h2 className="text-xs font-semibold text-[#4E5969]">更多工具</h2>
        </div>
        <section className="mb-9">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {SECONDARY_CARDS.map((card) => (
              <button
                key={card.path}
                type="button"
                onClick={() => navigate(card.path)}
                className="card-lift flex items-center gap-3 px-4 py-3.5 text-left cursor-pointer"
              >
                <span className="text-xl shrink-0 opacity-80">{card.icon}</span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold text-[#4E5969]">{card.title}</span>
                  <span className="block text-[11px] text-[#86909C] truncate">{card.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* --- 下区：备课出书 + 学情规划 双栏 --- */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section>
            <h2 className="text-sm font-semibold text-[#4E5969] mb-4">备课与出版</h2>
            <div className="flex flex-col gap-3">
              {LESSON_BOOK_CARDS.map((card) => {
                const count = card.usageKey ? (usage[card.usageKey] ?? 0) : undefined
                return (
                  <button
                    key={card.path}
                    type="button"
                    onClick={() => navigate(card.path)}
                    className="card-lift flex items-center gap-4 px-5 py-4 text-left cursor-pointer"
                  >
                    <span className="text-2xl shrink-0">{card.icon}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-[#1D2129]">{card.title}</span>
                      <span className="block text-xs text-[#4E5969] mt-0.5 truncate">{card.desc}</span>
                    </span>
                    {count != null && count > 0 && (
                      <span className="shrink-0 rounded-full bg-[#1D2129]/[0.05] px-2.5 py-0.5 text-[11px] text-[#165DFF]">
                        已用 {count} 次
                      </span>
                    )}
                    <span className="shrink-0 text-[#86909C] text-sm">→</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section>
            <h2 className="text-sm font-semibold text-[#4E5969] mb-4">学情与规划</h2>
            <div className="grid grid-cols-2 gap-3">
              {PLANNING_CARDS.map((card) => (
                <button
                  key={card.path}
                  type="button"
                  onClick={() => navigate(card.path)}
                  className="card-lift flex flex-col items-center justify-center p-8 text-center cursor-pointer"
                >
                  <span className="text-3xl mb-4">{card.icon}</span>
                  <span className="block text-sm font-semibold text-[#1D2129] mb-1.5">{card.title}</span>
                  <span className="block text-xs text-[#4E5969]">{card.desc}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </main>

      {/* ========== 底部状态栏 ========== */}
      <footer className="border-t border-[#1D2129]/[0.06] px-5 py-3" style={{ backgroundColor: '#F5F7FA' }}>
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#4E5969]">
          <span>当前账号：<strong className="text-[#1D2129]">{displayName}</strong>（{roleLabel}）</span>
          {stats.questionCount != null && (
            <>
              <span className="text-[#1D2129]/[0.12]">|</span>
              <span>题库总数量：<strong className="text-[#1D2129]" style={{ fontWeight: 700 }}>{stats.questionCount}</strong> 道试题</span>
            </>
          )}
        </div>
      </footer>
    </div>
  )
}
