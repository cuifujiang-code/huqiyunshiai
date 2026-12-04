import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { joinClassByLink } from '../../lib/classApi'

export default function StudentClassJoinPage() {
  const { token = '' } = useParams<{ token: string }>()
  const { profile, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const [status, setStatus] = useState<'loading' | 'done' | 'error'>('loading')
  const [message, setMessage] = useState('正在加入班级…')
  const joined = useRef(false)

  useEffect(() => {
    if (authLoading || joined.current) return
    if (!profile?.id) {
      setStatus('error')
      setMessage('请先登录学生账号，再通过链接加入班级')
      return
    }
    joined.current = true
    void (async () => {
      try {
        const r = await joinClassByLink(token, profile.id)
        setStatus('done')
        setMessage(r.alreadyJoined
          ? `你已在「${r.className}」中`
          : `已加入「${r.className}」${r.backfilled ? `，并收到 ${r.backfilled} 份讲义` : ''}`)
        window.setTimeout(() => navigate('/student/classes', { replace: true }), 1800)
      } catch (e) {
        setStatus('error')
        setMessage(e instanceof Error ? e.message : '加入班级失败')
      }
    })()
  }, [authLoading, profile, token, navigate])

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F5F7FA] px-4 text-[#1D2129]">
      <div className="w-full max-w-sm rounded-2xl border border-[#E5E6EB] bg-white/60 p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-blue-500/20 text-2xl">
          {status === 'loading' ? '⏳' : status === 'done' ? '✓' : '⚠️'}
        </div>
        <p className="mt-5 text-base font-medium text-[#1D2129]">
          {status === 'loading' ? '正在加入班级' : status === 'done' ? '加入成功' : '无法加入'}
        </p>
        <p className="mt-2 text-sm text-[#4E5969]">{message}</p>
        {status === 'done' && <p className="mt-3 text-xs text-[#86909C]">即将跳转到「我的班级」…</p>}
        {status === 'error' && (
          <button onClick={() => navigate('/student/dashboard')}
            className="mt-5 rounded-lg border border-[#E5E6EB] px-5 py-2 text-sm hover:bg-white">返回学习中心</button>
        )}
      </div>
    </div>
  )
}
