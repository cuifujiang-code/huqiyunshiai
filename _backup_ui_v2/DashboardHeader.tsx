import { useLocation, useNavigate } from 'react-router-dom'
import Logo from '../Logo'
import FeatureNav from './FeatureNav'
import { useAuth } from '../../context/AuthContext'
import { useMembership } from '../../context/MembershipContext'
import { useWallet } from '../../context/WalletContext'

interface Props {
  title: string
  /** 可选的标题补充说明（页面级副标题） */
  subtitle?: string
  backTo?: string
  backLabel?: string
  /** 传入后在标题栏下方显示功能导航（出题 / 诊断 / 教育规划） */
  featureNavRole?: 'teacher' | 'student'
}

export default function DashboardHeader({ title, subtitle, backTo, backLabel = '返回', featureNavRole }: Props) {
  const navigate = useNavigate()
  const location = useLocation()
  const { profile, signOut } = useAuth()
  const { statusLabel } = useMembership()
  const { wallet } = useWallet()

  const handleSignOut = async () => {
    await signOut()
    navigate('/login', { replace: true })
  }

  const homePath = profile?.role === 'teacher' ? '/teacher/dashboard' : '/student/dashboard'

  return (
    <>
      <header className="border-b border-blue-500/20 bg-slate-900/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Logo size="sm" />
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:gap-3">
            <span className="hidden text-sm text-slate-400 sm:inline">
              {title}
              {subtitle && <span className="ml-2 text-xs text-slate-500">· {subtitle}</span>}
            </span>
            {profile && (
              <span
                className="hidden shrink-0 whitespace-nowrap rounded-full border border-slate-700/70 px-2.5 py-0.5 text-xs text-slate-400 md:inline"
                title={statusLabel}
              >
                {statusLabel}
              </span>
            )}
            {profile && (
              <button
                type="button"
                onClick={() => navigate('/wallet-center')}
                title="查看积分明细与充值"
                className="shrink-0 whitespace-nowrap rounded-lg border border-amber-400/40 bg-gradient-to-r from-amber-500/15 to-yellow-500/5 px-3 py-1.5 text-sm font-medium text-amber-200 transition hover:border-amber-300/70 hover:bg-amber-500/20"
              >
                🪙 积分：{wallet?.balance ?? '—'}
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/member-center')}
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-200 transition hover:border-amber-400/60 hover:bg-amber-500/20"
            >
              会员中心
            </button>
            {backTo && (
              <button
                type="button"
                onClick={() => navigate(backTo)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 transition hover:border-blue-500/50"
              >
                {backLabel}
              </button>
            )}
            {!backTo && (
              <button
                type="button"
                onClick={() => navigate(homePath)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 transition hover:border-blue-500/50 sm:hidden"
              >
                首页
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 transition hover:border-blue-500/50 hover:text-blue-200"
            >
              退出
            </button>
          </div>
        </div>
      </header>
      {/* 二级页面统一面包屑：防止进入功能页后找不到回工作台的路 */}
      {!/\/dashboard\/?$/.test(location.pathname) && (
        <nav aria-label="面包屑" className="border-b border-white/[0.04] bg-slate-900/50">
          <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-1.5 text-xs sm:px-6">
            <button
              type="button"
              onClick={() => navigate(homePath)}
              className="text-slate-400 transition hover:text-[#5C9DFF]"
            >
              &lt; 返回工作台
            </button>
            <span className="text-slate-600">/</span>
            <span className="font-medium text-slate-200">{title}</span>
          </div>
        </nav>
      )}
      {featureNavRole && <FeatureNav role={featureNavRole} />}
    </>
  )
}
