import { useCallback, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import PaymentModal from '../components/membership/PaymentModal'
import PlanCard from '../components/membership/PlanCard'
import SubscribedStatusPanel from '../components/membership/SubscribedStatusPanel'
import { useAuth } from '../context/AuthContext'
import { useMembership } from '../context/MembershipContext'
import { STUDENT_PLANS, TEACHER_PLANS } from '../data/membershipPlans'
import {
  createMembershipOrder,
  getMembershipOrderStatus,
} from '../lib/membershipApi'
import type { PaymentMethod, SubscriptionPlan } from '../types/membership'

type PayPhase = 'idle' | 'processing' | 'success'

const POLL_INTERVAL_MS = 2000
const POLL_MAX_TIMES = 45 // 最多等待 90 秒

export default function MemberCenterPage() {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const { membership, statusLabel, isPaid, refreshMembership } = useMembership()

  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlan | null>(null)
  const [payPhase, setPayPhase] = useState<PayPhase>('idle')
  const [payError, setPayError] = useState<string>('')
  const [payHint, setPayHint] = useState<string>('')
  const [showPlans, setShowPlans] = useState(false)
  const plansRef = useRef<HTMLDivElement>(null)
  const pollingRef = useRef(false)

  const role = profile?.role ?? 'student'
  const plans = role === 'teacher' ? TEACHER_PLANS : STUDENT_PLANS
  const homePath = role === 'teacher' ? '/teacher/dashboard' : '/student/dashboard'

  const scrollToPlans = () => {
    setShowPlans(true)
    setTimeout(() => plansRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
  }

  const handleSubscribe = (plan: SubscriptionPlan) => setSelectedPlan(plan)

  /**
   * ★ 真实支付链路：
   *   1) 创建服务端订单（金额由服务端套餐表定价）；
   *   2) 收银台由支付网关完成，支付服务端回调后端验签；
   *   3) 前端只轮询订单状态，后端入账后再次拉取 /api/membership/status 刷新权益。
   *   前端不再调用任何模拟回调，也不在本地激活会员。
   */
  const handleConfirmPayment = useCallback(
    async (method: PaymentMethod) => {
      if (!selectedPlan || !profile?.id || pollingRef.current) return
      pollingRef.current = true
      const planId = selectedPlan.id
      setPayError('')
      setPayPhase('processing')
      setSelectedPlan(null)

      try {
        const checkout = await createMembershipOrder(planId, method)
        if (!checkout.orderNo || checkout.mode === 'unconfigured') {
          throw new Error(checkout.message || '支付网关尚未配置，订单未生成，会员不会开通')
        }
        setPayHint(`订单 ${checkout.orderNo} 已创建：请在${method === 'wechat' ? '微信' : '支付宝'}完成支付，本页面将自动确认到账。`)

        let paid = false
        for (let i = 0; i < POLL_MAX_TIMES; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
          const order = await getMembershipOrderStatus(checkout.orderNo)
          if (order.status === 'paid') { paid = true; break }
          if (order.status === 'cancelled' || order.status === 'failed') {
            throw new Error('订单已取消或支付失败，会员未开通')
          }
        }
        if (!paid) throw new Error('支付结果尚未确认，请稍后在会员中心刷新状态；会员权益未提前开通')

        await refreshMembership()
        setPayPhase('success')
        setShowPlans(false)
        window.setTimeout(() => {
          setPayPhase('idle')
          setPayHint('')
        }, 3000)
      } catch (err) {
        console.error('[MemberCenter] 支付失败:', err)
        setPayError(err instanceof Error ? err.message : String(err))
        setPayPhase('idle')
      } finally {
        pollingRef.current = false
      }
    },
    [selectedPlan, profile?.id, refreshMembership],
  )

  const showSubscribedPanel = isPaid && !showPlans && membership

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="会员中心" backTo={homePath} backLabel="返回工作台" />

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-[#1D2129] sm:text-3xl">会员中心</h1>
          <p className="mt-2 text-[#4E5969]">
            当前角色：<span className="text-[#0A9FCF]">{role === 'teacher' ? '教师' : '学生'}</span>
            <span className="mx-2 text-[#4E5969]">|</span>
            会员状态：<span className="text-[#D97706]">{statusLabel}</span>
          </p>
          {profile && <p className="mt-1 text-xs text-[#86909C]">账号：{profile.phone}</p>}
        </div>

        {showSubscribedPanel ? (
          <div className="mt-8">
            <SubscribedStatusPanel
              membership={membership}
              role={role}
              statusLabel={statusLabel}
              onRenew={scrollToPlans}
              onUpgrade={scrollToPlans}
            />
          </div>
        ) : (
          <>
            {!isPaid && (
              <p className="mt-6 text-center text-sm text-[#4E5969]">
                选择适合您的订阅方案，解锁更多 AI 能力
              </p>
            )}
            {isPaid && showPlans && (
              <p className="mt-6 text-center text-sm text-[#4E5969]">选择续费或升级方案</p>
            )}
          </>
        )}

        {(!isPaid || showPlans) && (
          <div ref={plansRef} className="mt-8 grid gap-6 sm:grid-cols-2">
            {plans.map((plan) => (
              <PlanCard key={plan.id} plan={plan} onSubscribe={handleSubscribe} />
            ))}
          </div>
        )}

        {!isPaid && (
          <div className="mt-8 rounded-xl border border-[#E5E6EB]/60 bg-white/40 p-4 text-sm text-[#4E5969]">
            <p className="font-medium text-[#4E5969]">免费体验额度</p>
            <ul className="mt-2 space-y-1">
              {role === 'teacher' ? (
                <li>· 教师免费用户：每月可 AI 出题 3 次</li>
              ) : (
                <li>· 学生免费用户：首次 AI 诊断免费，之后需付费</li>
              )}
            </ul>
          </div>
        )}

        <div className="mt-8 text-center">
          <button
            type="button"
            onClick={() => navigate(homePath)}
            className="text-sm text-[#86909C] underline-offset-2 hover:text-[#165DFF] hover:underline"
          >
            返回{role === 'teacher' ? '教师' : '学生'}工作台
          </button>
        </div>
      </main>

      {selectedPlan && (
        <PaymentModal
          plan={selectedPlan}
          open={!!selectedPlan}
          onClose={() => setSelectedPlan(null)}
          onConfirm={handleConfirmPayment}
        />
      )}

      {payPhase === 'processing' && (
        <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/75 backdrop-blur-sm">
          <div className="h-14 w-14 animate-spin rounded-full border-4 border-blue-500/30 border-t-cyan-400" />
          <p className="mt-6 text-lg font-medium text-[#1D2129]">等待支付结果确认...</p>
          {payHint && <p className="mt-3 max-w-md text-center text-sm text-[#1D2129]/80">{payHint}</p>}
        </div>
      )}

      {payPhase === 'success' && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="rounded-2xl border border-emerald-500/40 bg-white px-10 py-8 text-center shadow-2xl">
            <p className="text-4xl">✓</p>
            <p className="mt-3 text-xl font-bold text-[#00A870]">支付成功！</p>
            <p className="mt-2 text-sm text-[#4E5969]">会员权益已由服务端确认并生效</p>
          </div>
        </div>
      )}

      {payError && payPhase === 'idle' && (
        <div className="fixed bottom-6 left-1/2 z-[70] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl border border-rose-500/50 bg-rose-950/90 px-5 py-3 text-center text-sm text-[#F53F3F] shadow-2xl">
          <p>支付未完成：{payError}</p>
          <button
            type="button"
            onClick={() => setPayError('')}
            className="mt-1 text-xs text-[#F53F3F] underline hover:text-rose-100"
          >
            关闭
          </button>
        </div>
      )}
    </div>
  )
}
