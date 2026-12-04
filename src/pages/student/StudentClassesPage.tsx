import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import DashboardHeader from '../../components/layout/DashboardHeader'
import {
  previewClassByCode, joinClassByCode, fetchMyClasses, type MyClass,
} from '../../lib/classApi'

export default function StudentClassesPage() {
  const { profile } = useAuth()
  const studentId = profile?.id ?? ''

  const [myClasses, setMyClasses] = useState<MyClass[]>([])
  const [loading, setLoading] = useState(false)
  const [code, setCode] = useState('')
  const [preview, setPreview] = useState<{ id: string; name: string; grade: string; subject: string } | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [joining, setJoining] = useState(false)

  const load = useCallback(async () => {
    if (!studentId) return
    setLoading(true)
    try {
      setMyClasses(await fetchMyClasses(studentId))
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载班级失败')
    } finally {
      setLoading(false)
    }
  }, [studentId])

  useEffect(() => { void load() }, [load])

  const handlePreview = async () => {
    setError(''); setNotice(''); setPreview(null)
    if (!code.trim()) { setError('请输入邀请码'); return }
    try {
      setPreview(await previewClassByCode(code.trim()))
    } catch (e) {
      setError(e instanceof Error ? e.message : '邀请码无效')
    }
  }

  const handleJoin = async () => {
    setError(''); setNotice('')
    if (!studentId) { setError('请先登录学生账号'); return }
    setJoining(true)
    try {
      const r = await joinClassByCode(code.trim(), studentId)
      setNotice(r.alreadyJoined
        ? `你已在「${r.className}」中`
        : `已申请加入「${r.className}」，等待老师审批`)
      setCode(''); setPreview(null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '申请入班失败')
    } finally {
      setJoining(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="我的班级" backTo="/student/dashboard" backLabel="返回学习中心" featureNavRole="student" />
      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <p className="text-sm text-[#4E5969]">
          输入老师给的邀请码申请入班，或点开老师分享的免审批链接直接加入。入班后可收到老师分发的讲义。
        </p>
        {error && <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-[#F53F3F]">{error}</p>}
        {notice && <p className="mt-4 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-[#165DFF]">{notice}</p>}

        {/* 邀请码入班 */}
        <section className="mt-6 rounded-2xl border border-[#E5E6EB] bg-white/60 p-5">
          <h2 className="text-sm font-medium text-[#1D2129]">凭邀请码入班</h2>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input value={code} onChange={e => setCode(e.target.value.toUpperCase())}
              onKeyDown={e => { if (e.key === 'Enter') void handlePreview() }}
              placeholder="输入 6 位邀请码" maxLength={6}
              className="flex-1 rounded-lg border border-[#E5E6EB] bg-white px-4 py-2.5 text-sm tracking-widest outline-none focus:border-cyan-500" />
            <button onClick={() => void handlePreview()}
              className="rounded-lg border border-[#E5E6EB] px-4 py-2.5 text-sm hover:bg-white">查询班级</button>
          </div>
          {preview && (
            <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <p className="text-sm text-emerald-100">找到班级：<span className="font-semibold">{preview.name}</span></p>
              <p className="mt-1 text-xs text-[#4E5969]">{preview.grade || '未设年级'} · {preview.subject}</p>
              <button onClick={() => void handleJoin()} disabled={joining}
                className="mt-3 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-2 text-sm font-semibold disabled:opacity-50">
                {joining ? '提交中…' : '申请加入'}
              </button>
            </div>
          )}
        </section>

        {/* 我的班级列表 */}
        <section className="mt-8">
          <h2 className="text-sm font-medium text-[#1D2129]">我加入的班级（{myClasses.length}）</h2>
          {loading ? (
            <p className="mt-3 text-sm text-[#86909C]">加载中…</p>
          ) : myClasses.length === 0 ? (
            <p className="mt-3 text-sm text-[#86909C]">还没有加入班级，输入邀请码或点开老师的入班链接吧</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {myClasses.map(m => (
                <li key={m.id} className="flex items-center justify-between rounded-xl border border-[#E5E6EB] bg-white/60 px-4 py-3">
                  <div>
                    <span className="text-sm font-medium text-[#1D2129]">{m.class?.name || '班级'}</span>
                    <p className="mt-0.5 text-xs text-[#86909C]">{m.class?.grade || ''} · {m.class?.subject || ''} · {m.source === 'link' ? '链接入班' : '邀请码入班'}</p>
                  </div>
                  <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs text-[#00A870]">已加入</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  )
}
