/**
 * 学生个人学情页（老师下钻）
 *
 * 展示逻辑已抽为公共组件 StudentProfileView，家长端「学情详情」Tab 复用同一组件。
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import StudentProfileView from '../../components/student/StudentProfileView'
import type { StudentDetailData } from '../../components/student/StudentProfileView'
import { friendlyError } from '../../lib/friendlyError'

export default function TeacherStudentDetailPage() {
  const { userId = '' } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState<StudentDetailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch(`/api/teacher/student-analytics/${userId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.message || '加载失败')
      setData(j)
    } catch (e: any) {
      setErr(friendlyError(e, '加载学生学情失败'))
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => { void load() }, [load])

  /** 勾选错题 → 一键布置针对性作业（身份由后端从 token + 绑定表反查） */
  const assignMistakes = useCallback(async (mistakeIds: string[]) => {
    const token = localStorage.getItem('huaqi.auth.token') || ''
    const res = await fetch('/api/teacher/assignments/from-mistakes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ studentUserId: userId, mistakeIds }),
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || j?.success === false) throw new Error(friendlyError(j?.message, '布置失败，请稍后重试'))
    return j?.message || `已推送 ${mistakeIds.length} 道错题给学生`
  }, [userId])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <span className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      </div>
    )
  }

  if (err || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-center">
          <p className="text-sm text-red-600">{err || '该学生未绑定到你'}</p>
          <button onClick={() => navigate(-1)} className="mt-3 rounded-md border border-slate-200 px-4 py-2 text-sm text-slate-600">
            返回
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1180px] items-center gap-3 px-6 py-4">
          <NotificationBell align="left" />
          <button onClick={() => navigate(-1)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100">←</button>
          <div>
            <h1 className="text-[16px] font-semibold text-slate-800">{data.student.name || '未命名学生'}</h1>
            <p className="text-[11px] text-slate-500">{data.student.grade} · {data.student.region}</p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1180px] px-6 py-6">
        <StudentProfileView data={data} showStudentHeader onAssignMistakes={assignMistakes} />
      </main>
    </div>
  )
}
