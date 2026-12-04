import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Logo from '../components/Logo'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'
import {
  authenticateWithPhone,
  formatPhoneE164,
  sendPhoneOtp,
  validatePassword,
} from '../lib/phoneAuth'
import { bindParent } from '../lib/educationPlanning'
import type { UserRole } from '../lib/supabase'

function defaultDashboard(role: UserRole) {
  if (role === 'admin') return '/admin/dashboard'
  if (role === 'teacher') return '/teacher/dashboard'
  if (role === 'parent') return '/parent/dashboard'
  return '/student/dashboard'
}

function resolveRedirect(role: UserRole, redirectParam: string | null) {
  if (!redirectParam || !redirectParam.startsWith('/')) return defaultDashboard(role)
  if (redirectParam.startsWith('/admin/') && role !== 'admin') return defaultDashboard(role)
  if (redirectParam.startsWith('/teacher/') && role !== 'teacher' && role !== 'admin') return defaultDashboard(role)
  if (redirectParam.startsWith('/student/') && role !== 'student') return defaultDashboard(role)
  if (redirectParam.startsWith('/parent/') && role !== 'parent') return defaultDashboard(role)
  return redirectParam
}

export default function LoginPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { profile, ensureProfile, applyLocalMockProfile, isAuthenticated } = useAuth()
  const { showBonus } = useWallet()

  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<UserRole>('student')
  const [inviteCode, setInviteCode] = useState('')
  const [otp, setOtp] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [welcomeBonus, setWelcomeBonus] = useState(0)

  useEffect(() => {
    const roleParam = searchParams.get('role')
    if (roleParam === 'teacher' || roleParam === 'student' || roleParam === 'parent') {
      setRole(roleParam)
    }
  }, [searchParams])

  useEffect(() => {
    if (isAuthenticated && profile) {
      const target = resolveRedirect(profile.role, searchParams.get('redirect'))
      navigate(target, { replace: true })
    }
  }, [isAuthenticated, profile, navigate, searchParams])

  useEffect(() => {
    if (countdown <= 0) return
    const timer = window.setTimeout(() => setCountdown((c) => c - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown])

  const validatePhone = (): string | null => {
    const formattedPhone = formatPhoneE164(phone.trim())
    if (!/^\+86\d{11}$/.test(formattedPhone)) {
      setError('请输入有效的 11 位中国大陆手机号')
      return null
    }
    return formattedPhone
  }

  const handleSendOtp = async () => {
    setError('')
    setMessage('')

    const formattedPhone = validatePhone()
    if (!formattedPhone) return

    const pwdError = validatePassword(password)
    if (pwdError) {
      setError(pwdError)
      return
    }

    setLoading(true)
    try {
      const bonus = await sendPhoneOtp(formattedPhone, password, role)
      if (bonus > 0) setWelcomeBonus(bonus)
      setOtpSent(true)
      setCountdown(60)
      setMessage(
        '验证码已发送。开发阶段请在 Supabase 控制台配置 Test Phone Numbers，使用测试验证码（如 123456）完成验证。',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送验证码失败'
      if (msg === 'SUPABASE_NOT_CONFIGURED') {
        setOtpSent(true)
        setCountdown(60)
        setMessage('未配置 Supabase，开发模式：验证码可输入 123456')
      } else {
        setError(msg)
      }
    } finally {
      setLoading(false)
    }
  }

  const handleConfirmLogin = async () => {
    setError('')
    setMessage('')

    const formattedPhone = validatePhone()
    if (!formattedPhone) return

    const pwdError = validatePassword(password)
    if (pwdError) {
      setError(pwdError)
      return
    }

    if (otpSent && !otp.trim()) {
      setError('请输入验证码')
      return
    }

    if (role === 'parent' && !inviteCode.trim()) {
      setError('家长注册请填写学生提供的邀请码')
      return
    }

    setLoading(true)
    try {
      const result = await authenticateWithPhone({
        phone: formattedPhone,
        password,
        role,
        otp: otp.trim(),
        otpSent,
      })

      if (result.notice) {
        setMessage(result.notice)
      }

      // 首次注册：弹出「赠送 100 积分」并引导完善角色资料
      if (welcomeBonus > 0) showBonus(welcomeBonus)

      if (result.mode === 'local') {
        applyLocalMockProfile(result.profile)
        navigate(resolveRedirect(result.profile.role, searchParams.get('redirect')), { replace: true })
        return
      }

      const userProfile = await ensureProfile(formattedPhone, role, result.session.user.id)
      if (!userProfile) {
        throw new Error('登录成功但无法创建用户资料')
      }

      if (role === 'parent' && inviteCode.trim()) {
        const bindRes = await bindParent({
          parent_user_id: result.session.user.id,
          invite_code: inviteCode.trim(),
        })
        if (!bindRes.success) {
          setError(bindRes.message || '邀请码绑定失败，请核对后重试')
          return
        }
        setMessage(bindRes.message || '绑定成功，正在进入家长中心…')
      }

      navigate(resolveRedirect(userProfile.role, searchParams.get('redirect')), { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-white px-4 py-10">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute -top-32 -left-32 h-96 w-96 rounded-full bg-blue-600/20 blur-3xl" />
        <div className="absolute -right-32 -bottom-32 h-96 w-96 rounded-full bg-cyan-500/15 blur-3xl" />
      </div>

      <div className="relative w-full max-w-md">
        <div className="mb-8 text-center">
          <Logo />
          <h1 className="mt-6 bg-gradient-to-r from-blue-300 via-cyan-200 to-blue-400 bg-clip-text text-3xl font-bold tracking-wide text-transparent sm:text-4xl">
            华祺云师AI
          </h1>
          <p className="mt-2 text-sm text-[#4E5969]">手机号 + 密码登录 · Supabase 认证</p>
          <Link to="/" className="mt-3 inline-block text-xs text-[#165DFF] hover:underline">
            ← 返回首页
          </Link>
        </div>
        <div className="rounded-2xl border border-blue-500/20 bg-white/80 p-6 shadow-2xl shadow-blue-900/20 backdrop-blur-sm sm:p-8">
          <div className="space-y-5">
            <div>
              <label htmlFor="phone" className="mb-1.5 block text-sm font-medium text-[#4E5969]">
                手机号
              </label>
              <input
                id="phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="请输入 11 位手机号"
                className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-3 text-[#1D2129] placeholder-slate-500 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            <div>
              <label htmlFor="role" className="mb-1.5 block text-sm font-medium text-[#4E5969]">
                身份角色
              </label>
              <select
                id="role"
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-3 text-[#1D2129] outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30"
              >
                <option value="student">学生</option>
                <option value="teacher">教师</option>
                <option value="parent">家长</option>
              </select>
            </div>
            {role === 'parent' && (
              <div>
                <label htmlFor="inviteCode" className="mb-1.5 block text-sm font-medium text-[#4E5969]">
                  学生邀请码
                </label>
                <input
                  id="inviteCode"
                  type="text"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                  placeholder="请输入孩子分享的 8 位邀请码"
                  maxLength={12}
                  className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-3 font-mono tracking-widest text-[#1D2129] placeholder-slate-500 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30"
                />
                <p className="mt-1 text-xs text-[#86909C]">新家长注册必填；已注册家长可在家长中心继续绑定</p>
              </div>
            )}
            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-[#4E5969]">
                密码
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位，请自行设置"
                minLength={6}
                autoComplete="new-password"
                className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-3 text-[#1D2129] placeholder-slate-500 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            {otpSent && (
              <div>
                <label htmlFor="otp" className="mb-1.5 block text-sm font-medium text-[#4E5969]">
                  验证码
                </label>
                <input
                  id="otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="Supabase 测试验证码（如 123456）"
                  className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-3 text-[#1D2129] placeholder-slate-500 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
            )}
            {error && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-[#F53F3F]">
                {error}
              </p>
            )}
            {message && (
              <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-[#00A870]">
                {message}
              </p>
            )}
            <div className="flex flex-col gap-3 pt-1 sm:flex-row">
              <button
                type="button"
                onClick={handleSendOtp}
                disabled={loading || countdown > 0 || password.length < 6}
                className="flex-1 rounded-xl border border-blue-500/40 bg-blue-500/10 px-4 py-3 text-sm font-medium text-[#165DFF] transition hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {countdown > 0 ? `${countdown}s 后重发` : '发送验证码'}
              </button>
              <button
                type="button"
                onClick={handleConfirmLogin}
                disabled={loading}
                className="flex-1 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-3 text-sm font-medium text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? '登录中...' : '确认登录'}
              </button>
            </div>
            <p className="text-center text-xs text-[#86909C]">
              新用户：发送验证码 → 输入测试 OTP → 确认登录即完成注册
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
