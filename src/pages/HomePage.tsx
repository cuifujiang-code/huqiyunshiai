import { Link } from 'react-router-dom'
import Logo from '../components/Logo'
import { ALL_PLANS } from '../data/membershipPlans'

const FEATURES = [
  {
    icon: '📝',
    tone: 'from-[#E8F3FF] to-[#D6E8FF]',
    title: 'AI 智能出题',
    desc: '输入教学需求，一键生成完整试卷。支持选择题、填空题、计算题与实验探究题，可导出 PDF。',
    tag: '教师核心功能',
  },
  {
    icon: '📊',
    tone: 'from-[#E8FFF3] to-[#D6F5E3]',
    title: '学习诊断报告',
    desc: '基于考试数据生成 AI 诊断报告，包含失分归因、薄弱知识点、错题解析与 14 天提升计划。',
    tag: '学生核心功能',
  },
  {
    icon: '🎯',
    tone: 'from-[#F5E8FF] to-[#E8D9FF]',
    title: 'AI 教育规划',
    desc: '基于学生画像生成个性化培养路径，拆解阶段性目标与任务，覆盖中考、高考、竞赛等多元升学方向。',
    tag: '教师 & 学生',
  },
  {
    icon: '📁',
    tone: 'from-[#FFF3E8] to-[#FFE4CC]',
    title: '教学资产管理',
    desc: '试卷自动保存至个人题库，规划与诊断报告可存档分享，会员方案灵活订阅，助力教学全流程数字化。',
    tag: '教师 & 学生',
  },
]

const STATS = [
  { value: '10,000+', label: '精选教研资源' },
  { value: '91 万+', label: '公式结构解析' },
  { value: '3 分钟', label: '完成一份试卷诊断' },
  { value: '100%', label: '数据存储在境内' },
]

function loginHref(role: 'teacher' | 'student', redirect?: string) {
  const params = new URLSearchParams({ role })
  if (redirect) params.set('redirect', redirect)
  return `/login?${params.toString()}`
}

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      {/* 顶部导航：白底 + 极细底边 */}
      <header className="sticky top-0 z-40 border-b border-[#E5E6EB] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <Logo size="sm" />
            <span className="text-base font-bold tracking-tight text-[#1D2129]">华祺云师<span className="text-[#165DFF]">AI</span></span>
          </Link>
          <nav className="flex items-center gap-2 sm:gap-5">
            <a href="#features" className="hidden text-sm text-[#4E5969] transition hover:text-[#165DFF] sm:inline">功能</a>
            <a href="#workflow" className="hidden text-sm text-[#4E5969] transition hover:text-[#165DFF] sm:inline">使用流程</a>
            <a href="#pricing" className="hidden text-sm text-[#4E5969] transition hover:text-[#165DFF] sm:inline">价格</a>
            <Link
              to="/login"
              className="rounded-[10px] border border-[#E5E6EB] bg-white px-4 py-1.5 text-sm font-medium text-[#4E5969] transition hover:border-[#165DFF] hover:text-[#165DFF]"
            >
              登录
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero：明亮蓝白渐变 + 深灰黑标题 */}
      <section className="relative overflow-hidden px-4 pb-16 pt-16 sm:px-6 sm:pb-24 sm:pt-20">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_-10%,#DCEBFF_0%,#EDF4FF_38%,#F5F7FA_78%)]" />
        <div className="pointer-events-none absolute -left-24 top-20 h-72 w-72 rounded-full bg-[#165DFF]/[0.06] blur-3xl" />
        <div className="pointer-events-none absolute -right-24 top-8 h-80 w-80 rounded-full bg-[#722ED1]/[0.05] blur-3xl" />
        <div className="relative mx-auto max-w-4xl text-center">
          <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#165DFF]/20 bg-white px-4 py-1.5 text-xs font-medium text-[#165DFF] shadow-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-[#00B42A]" />
            AI 智能教学 · 学情诊断 · 教育规划
          </p>
          <h1 className="text-4xl font-bold leading-tight tracking-tight text-[#1D2129] sm:text-5xl lg:text-6xl">
            让 AI 成为每位老师的
            <span className="bg-gradient-to-r from-[#165DFF] to-[#0A9FCF] bg-clip-text text-transparent"> 教学搭档</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-[#4E5969] sm:text-lg">
            从智能出题、试卷诊断到升学规划，华祺云师 AI 把教研全流程装进一个工作台。
            数据全部存储于境内，安全合规、稳定可信。
          </p>
          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              to={loginHref('teacher', '/teacher/dashboard')}
              className="w-full rounded-[10px] bg-[#165DFF] px-8 py-3.5 text-base font-semibold text-white shadow-[0_6px_18px_rgba(22,93,255,0.24)] transition hover:bg-[#0E42D2] hover:shadow-[0_10px_24px_rgba(22,93,255,0.32)] sm:w-auto"
            >
              我是教师，开始使用
            </Link>
            <Link
              to={loginHref('student', '/student/dashboard')}
              className="w-full rounded-[10px] border border-[#165DFF]/25 bg-white px-8 py-3.5 text-base font-semibold text-[#165DFF] shadow-sm transition hover:border-[#165DFF]/50 hover:bg-[#E8F3FF]/60 sm:w-auto"
            >
              我是学生，进入学习中心
            </Link>
          </div>
          <p className="mt-4 text-xs text-[#86909C]">无需信用卡 · 注册即赠体验积分</p>
        </div>
      </section>

      {/* 数据背书条 */}
      <section className="border-y border-[#E5E6EB] bg-white">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-4 px-4 py-6 sm:px-6 md:grid-cols-4">
          {STATS.map((s) => (
            <div key={s.label} className="text-center">
              <div className="text-xl font-bold text-[#165DFF] sm:text-2xl">{s.value}</div>
              <div className="mt-1 text-xs text-[#86909C]">{s.label}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 核心功能 */}
      <section id="features" className="px-4 py-16 sm:px-6 sm:py-20">
        <div className="mx-auto max-w-6xl">
          <div className="text-center">
            <span className="inline-block rounded-md bg-[#E8F3FF] px-2.5 py-1 text-xs font-semibold text-[#165DFF]">核心能力</span>
            <h2 className="mt-4 text-2xl font-bold text-[#1D2129] sm:text-3xl">覆盖教与学的完整闭环</h2>
            <p className="mt-3 text-sm text-[#4E5969]">从备课组卷到学情诊断，每一步都有 AI 辅助</p>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f) => (
              <div
                key={f.title}
                className="group rounded-2xl border border-[#E5E6EB] bg-white p-6 shadow-[0_1px_2px_rgba(29,33,41,0.03),0_4px_14px_rgba(29,33,41,0.05)] transition duration-300 hover:-translate-y-1 hover:border-[#165DFF]/30 hover:shadow-[0_10px_28px_rgba(29,33,41,0.10)]"
              >
                <div className={`flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br ${f.tone} text-2xl`}>{f.icon}</div>
                <div className="mt-4 inline-block rounded-full bg-[#F2F3F5] px-2.5 py-0.5 text-[11px] font-medium text-[#4E5969]">{f.tag}</div>
                <h3 className="mt-3 text-lg font-semibold text-[#1D2129]">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#4E5969]">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 使用流程 */}
      <section id="workflow" className="px-4 pb-16 sm:px-6 sm:pb-20">
        <div className="mx-auto max-w-6xl overflow-hidden rounded-2xl border border-[#E5E6EB] bg-white px-6 py-10 shadow-sm sm:px-10">
          <h2 className="text-center text-2xl font-bold text-[#1D2129] sm:text-3xl">三步完成一次教研闭环</h2>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {[
              { n: '01', t: '上传或描述需求', d: '上传试卷 / 教辅图片，或直接输入知识点、题型与难度要求。' },
              { n: '02', t: 'AI 结构化处理', d: '自动拆题、提取公式、归因失分点，生成可编辑的结构化结果。' },
              { n: '03', t: '导出与沉淀', d: '一键导出 Word / PDF 讲义，沉淀到个人题库，持续复用。' },
            ].map((s) => (
              <div key={s.n} className="relative rounded-xl border border-[#E5E6EB] bg-[#F7F9FC] p-5">
                <span className="text-2xl font-bold text-[#165DFF]/25">{s.n}</span>
                <h3 className="mt-1 text-base font-semibold text-[#1D2129]">{s.t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#4E5969]">{s.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 价格方案 */}
      <section id="pricing" className="px-4 pb-20 sm:px-6">
        <div className="mx-auto max-w-6xl">
          <div className="text-center">
            <h2 className="text-2xl font-bold text-[#1D2129] sm:text-3xl">简单透明的价格</h2>
            <p className="mt-3 text-sm text-[#4E5969]">登录后在会员中心完成下单，支付验签成功后自动开通</p>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {ALL_PLANS.map((plan) => (
              <div
                key={plan.id}
                className={`relative flex flex-col rounded-2xl border bg-white p-5 shadow-sm transition duration-300 hover:-translate-y-1 ${
                  plan.recommended ? 'border-[#165DFF]/40 ring-2 ring-[#165DFF]/10' : 'border-[#E5E6EB]'
                }`}
              >
                {plan.badge && (
                  <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 rounded-full bg-[#165DFF] px-3 py-0.5 text-[11px] font-bold text-white shadow-sm">
                    {plan.badge}
                  </span>
                )}
                <h3 className="text-sm font-semibold text-[#4E5969]">{plan.name}</h3>
                <p className="mt-2 text-2xl font-bold text-[#1D2129]">{plan.priceLabel}</p>
                <ul className="mt-4 flex-1 space-y-2.5">
                  {plan.features.slice(0, 3).map((feat) => (
                    <li key={feat} className="flex gap-2 text-xs leading-relaxed text-[#4E5969]">
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#E8FFF3] text-[10px] font-bold text-[#00A870]">✓</span>
                      {feat}
                    </li>
                  ))}
                </ul>
                <Link
                  to={loginHref(plan.role, '/member-center')}
                  className={`mt-5 block rounded-[10px] py-2.5 text-center text-sm font-semibold transition ${
                    plan.recommended
                      ? 'bg-[#165DFF] text-white hover:bg-[#0E42D2]'
                      : 'border border-[#165DFF]/25 bg-[#E8F3FF]/50 text-[#165DFF] hover:bg-[#E8F3FF]'
                  }`}
                >
                  {plan.cta}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="border-t border-[#E5E6EB] bg-white px-4 py-8 text-center text-sm text-[#86909C] sm:px-6">
        <p>华祺云师AI · 让 AI 成为每位师生的专属教学助手</p>
        <p className="mt-2">
          <Link to="/login" className="text-[#165DFF] hover:underline">登录</Link>
          <span className="mx-2">·</span>
          <a href="#pricing" className="text-[#165DFF] hover:underline">查看价格</a>
          <span className="mx-2">·</span>
          <Link to="/legal/privacy" className="text-[#165DFF] hover:underline">隐私政策</Link>
        </p>
      </footer>
    </div>
  )
}
