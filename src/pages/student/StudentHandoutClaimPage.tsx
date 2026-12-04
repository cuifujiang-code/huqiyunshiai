/**
 * 讲义分享链接落地页：/student/handout/:shareCode
 * 老师发布的分享链接直接指向这里。学生已登录（ProtectedRoute），
 * 页面自动凭 URL 中的分享码领取讲义，成功后跳转到在线阅读/练习页。
 */
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import DashboardHeader from '../../components/layout/DashboardHeader'
import { useAuth } from '../../context/AuthContext'
import { claimTextbook } from '../../lib/studentTextbookApi'

type State = 'loading' | 'done' | 'error'

export default function StudentHandoutClaimPage() {
  const { shareCode = '' } = useParams()
  const navigate = useNavigate()
  const { profile } = useAuth()
  const studentId = profile?.id ?? ''
  const [state, setState] = useState<State>('loading')
  const [message, setMessage] = useState('正在领取讲义…')
  const claimedRef = useRef(false)

  useEffect(() => {
    if (!shareCode || !studentId || claimedRef.current) return
    claimedRef.current = true
    claimTextbook(shareCode.toUpperCase(), studentId)
      .then((r) => {
        setState('done')
        setMessage(`已领取《${r.title}》，正在打开…`)
        window.setTimeout(() => navigate(`/student/textbook/${encodeURIComponent(r.taskId)}`, { replace: true }), 800)
      })
      .catch((e) => {
        setState('error')
        setMessage(e instanceof Error ? e.message : '领取失败')
      })
  }, [shareCode, studentId, navigate])

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="领取讲义" backTo="/student/my-textbooks" featureNavRole="student" />
      <main className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
        <div className="mb-5 text-5xl">{state === 'loading' ? '⏳' : state === 'done' ? '✅' : '⚠️'}</div>
        <h2 className="mb-2 text-xl font-semibold text-[#1D2129]">
          {state === 'loading' ? '正在领取讲义' : state === 'done' ? '领取成功' : '领取失败'}
        </h2>
        <p className={`text-sm ${state === 'error' ? 'text-[#F53F3F]' : 'text-[#4E5969]'}`}>{message}</p>
        {shareCode && (
          <p className="mt-4 text-xs text-[#86909C]">分享码：<code className="tracking-widest text-[#4E5969]">{shareCode.toUpperCase()}</code></p>
        )}
        <button
          onClick={() => navigate('/student/my-textbooks')}
          className="mt-8 rounded-xl border border-[#E5E6EB] px-5 py-2.5 text-sm text-[#1D2129] hover:border-blue-500/50"
        >
          前往我的讲义
        </button>
      </main>
    </div>
  )
}
