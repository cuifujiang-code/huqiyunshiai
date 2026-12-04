import { useLocation, useNavigate } from 'react-router-dom'
import Logo from '../Logo'
import FeatureNav from './FeatureNav'
import { useAuth } from '../../context/AuthContext'
import { useMembership } from '../../context/MembershipContext'
import { useWallet } from '../../context/WalletContext'
import NotificationBell from './NotificationBell'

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
      <header className="border-b border-[#E5E6EB] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Logo size="sm" />
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:gap-3">
            <span className="hidden text-sm text-[#4E5969] sm:inline">
              {title}
              {subtitle && <span className="ml-2 text-xs text-[#86909C]">· {subtitle}</span>}
            </span>
            {profile && <NotificationBell />}
            {profile && (
              <span
                className="hidden shrink-0 whitespace-nowrap rounded-full border border-[#E5E6EB]/70 px-2.5 py-0.5 text-xs text-[#4E5969] md:inline"
                title={statusLabel}
              >
                {statusLabel}
              </span>
            )}
            {profile && (
              <button
                type="button"
                onClick={() => navigate('/wallet-center')}
                title={profile?.role === 'student'
                  ? `积分余额 ${wallet?.balance ?? 0} · 完成试卷诊断每次奖励 2 积分`
                  : '查看积分明细与充值'}
                className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium transition hover:text-[#165DFF] ${
                  (wallet?.balance ?? 999) < 20 ? 'text-[#F53F3F]' : 'text-[#4E5969]'
                }`}
              >
                🪙 {profile?.role === 'student' ? '学情积分' : '积分'} {wallet?.balance ?? '—'}
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/member-center')}
              className="text-xs text-[#86909C] transition hover:text-[#165DFF]"
            >
              会员
            </button>
            {backTo && (
              <button
                type="button"
                onClick={() => navigate(backTo)}
                className="rounded-lg border border-[#E5E6EB] px-3 py-1.5 text-sm text-[#4E5969] transition hover:border-[#165DFF]"
              >
                {backLabel}
              </button>
            )}
            {!backTo && (
              <button
                type="button"
                onClick={() => navigate(homePath)}
                className="rounded-lg border border-[#E5E6EB] px-3 py-1.5 text-sm text-[#4E5969] transition hover:border-[#165DFF] sm:hidden"
              >
                首页
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-lg border border-[#E5E6EB] px-3 py-1.5 text-sm text-[#4E5969] transition hover:border-[#165DFF] hover:text-[#165DFF]"
            >
              退出
            </button>
          </div>
        </div>
      </header>
      {/* 二级页面统一面包屑：防止进入功能页后找不到回工作台的路 */}
      {!/\/dashboard\/?$/.test(location.pathname) && (
        <nav aria-label="面包屑" className="border-b border-[#E5E6EB] bg-white">
          <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-1.5 text-xs sm:px-6">
            <button
              type="button"
              onClick={() => navigate(homePath)}
              className="text-[#4E5969] transition hover:text-[#165DFF]"
            >
              &lt; 返回工作台
            </button>
            <span className="text-[#4E5969]">/</span>
            <span className="font-medium text-[#1D2129]">{title}</span>
          </div>
        </nav>
      )}
      {featureNavRole && <FeatureNav role={featureNavRole} />}
    </>
  )
}
