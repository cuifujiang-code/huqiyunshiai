import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import DashboardHeader from '../../components/layout/DashboardHeader'
import {
  createClass, fetchTeacherClasses, fetchClassMembers, approveClassMember,
  removeClassMember, archiveClassApi, type ClassItem, type ClassMember,
} from '../../lib/classApi'

export default function TeacherClassesPage() {
  const { profile } = useAuth()
  const teacherId = profile?.id ?? ''

  const [classes, setClasses] = useState<ClassItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // 建班表单
  const [newName, setNewName] = useState('')
  const [newGrade, setNewGrade] = useState('')
  const [newSubject, setNewSubject] = useState('数学')

  // 选中的班级 + 成员
  const [selectedId, setSelectedId] = useState('')
  const [members, setMembers] = useState<ClassMember[]>([])
  const [membersLoading, setMembersLoading] = useState(false)

  const loadClasses = useCallback(async () => {
    if (!teacherId) return
    setLoading(true)
    try {
      const list = await fetchTeacherClasses(teacherId)
      setClasses(list)
      setSelectedId(prev => prev || list[0]?.id || '')
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载班级失败')
    } finally {
      setLoading(false)
    }
  }, [teacherId])

  const loadMembers = useCallback(async (classId: string) => {
    if (!classId || !teacherId) return
    setMembersLoading(true)
    try {
      setMembers(await fetchClassMembers(classId, teacherId))
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载成员失败')
    } finally {
      setMembersLoading(false)
    }
  }, [teacherId])

  useEffect(() => { void loadClasses() }, [loadClasses])
  useEffect(() => { if (selectedId) void loadMembers(selectedId) }, [selectedId, loadMembers])

  const selected = classes.find(c => c.id === selectedId)

  const handleCreate = async () => {
    setError(''); setNotice('')
    if (!teacherId) { setError('请先登录教师账号'); return }
    if (!newName.trim()) { setError('请填写班级名称'); return }
    try {
      const c = await createClass({ teacherId, name: newName.trim(), grade: newGrade.trim(), subject: newSubject })
      setNotice(`班级「${c.name}」已创建`)
      setNewName(''); setNewGrade('')
      await loadClasses()
      setSelectedId(c.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败')
    }
  }

  const handleApprove = async (studentId: string) => {
    setError(''); setNotice('')
    try {
      const backfilled = await approveClassMember(selectedId, studentId, teacherId)
      setNotice(`已通过入班${backfilled ? `，并补发 ${backfilled} 份历史讲义` : ''}`)
      await loadMembers(selectedId)
      await loadClasses()
    } catch (e) {
      setError(e instanceof Error ? e.message : '审批失败')
    }
  }

  const handleRemove = async (studentId: string) => {
    if (!window.confirm('确定移出该学生？历史讲义记录会保留，但不再接收新分发。')) return
    try {
      await removeClassMember(selectedId, studentId, teacherId)
      setNotice('已移出班级')
      await loadMembers(selectedId)
      await loadClasses()
    } catch (e) {
      setError(e instanceof Error ? e.message : '移出失败')
    }
  }

  const handleArchive = async () => {
    if (!window.confirm('确定归档该班级？归档后停止新分发，历史记录保留。')) return
    try {
      await archiveClassApi(selectedId, teacherId)
      setNotice('班级已归档')
      setSelectedId('')
      await loadClasses()
    } catch (e) {
      setError(e instanceof Error ? e.message : '归档失败')
    }
  }

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setNotice(`${label}已复制`) }
    catch { setError('复制失败，请手动选择文本') }
  }

  const linkUrl = selected?.link_token
    ? `${window.location.origin}/student/class-join/${selected.link_token}`
    : ''

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader title="我的班级" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <p className="text-sm text-[#4E5969]">
          创建班级后，可凭邀请码（需审批）或免审批链接让学生入班。分发讲义时选择班级，全班自动收到。
        </p>
        {error && <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-[#F53F3F]">{error}</p>}
        {notice && <p className="mt-4 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-[#165DFF]">{notice}</p>}

        {/* 建班表单 */}
        <section className="mt-6 rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
          <h2 className="text-sm font-medium text-[#1D2129]">新建班级</h2>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="班级名，如 高三(1)班"
              className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-2 text-sm outline-none focus:border-[#165DFF]" />
            <input value={newGrade} onChange={e => setNewGrade(e.target.value)} placeholder="年级（可选）"
              className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-2 text-sm outline-none focus:border-[#165DFF]" />
            <select value={newSubject} onChange={e => setNewSubject(e.target.value)}
              className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] px-3 py-2 text-sm outline-none focus:border-[#165DFF]">
              <option value="数学">数学</option><option value="物理">物理</option><option value="化学">化学</option><option value="语文">语文</option><option value="英语">英语</option>
            </select>
          </div>
          <button onClick={() => void handleCreate()} disabled={loading}
            className="btn-brand mt-4 rounded-[8px] px-5 py-2 text-sm font-semibold disabled:opacity-40">
            创建班级
          </button>
        </section>

        {/* 班级列表 */}
        <section className="mt-8">
          <h2 className="text-sm font-medium text-[#1D2129]">我的班级（{classes.length}）</h2>
          {loading && classes.length === 0 ? (
            <p className="mt-3 text-sm text-[#4E5969]">加载中…</p>
          ) : classes.length === 0 ? (
            <p className="mt-3 text-sm text-[#4E5969]">还没有班级，先创建一个吧</p>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {classes.map(c => (
                <button key={c.id} onClick={() => setSelectedId(c.id)}
                  className={`rounded-[12px] border p-4 text-left transition ${selectedId === c.id ? 'border-[#165DFF] bg-[#1C2A42]' : 'border-[#1D2129]/[0.08] bg-[#FFFFFF] hover:border-white/20'}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#1D2129]">{c.name}</span>
                    <span className="text-xs text-[#4E5969]">{c.memberCount || 0} 人</span>
                  </div>
                  <div className="mt-1 text-xs text-[#4E5969]">{c.grade || '未设年级'} · {c.subject}</div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 选中班级详情 */}
        {selected && (
          <section className="mt-6 rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#1D2129]">{selected.name}</h2>
              <button onClick={() => void handleArchive()} className="text-xs text-[#4E5969] hover:text-[#F53F3F]">归档班级</button>
            </div>

            {/* 邀请码 + 免审批链接 */}
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-[8px] border border-emerald-500/20 bg-emerald-500/[0.06] p-4">
                <p className="text-xs text-[#00A870]/80">邀请码（学生输入，需你审批）</p>
                <p className="mt-2 font-mono text-2xl font-bold tracking-widest text-emerald-100">{selected.join_code}</p>
                <button onClick={() => void copy(selected.join_code, '邀请码')}
                  className="mt-3 rounded-lg border border-emerald-400/40 px-3 py-1.5 text-xs text-[#00A870] hover:bg-emerald-500/20">复制邀请码</button>
              </div>
              <div className="rounded-[8px] border border-blue-500/20 bg-blue-500/[0.06] p-4">
                <p className="text-xs text-[#165DFF]/80">免审批链接（发群里，点开即入班）</p>
                <p className="mt-2 break-all font-mono text-xs text-[#1D2129]">{linkUrl}</p>
                <button onClick={() => void copy(linkUrl, '入班链接')}
                  className="mt-3 rounded-lg border border-blue-400/40 px-3 py-1.5 text-xs text-[#165DFF] hover:bg-blue-500/20">复制入班链接</button>
              </div>
            </div>

            {/* 成员列表 */}
            <div className="mt-6">
              <h3 className="text-sm font-medium text-[#1D2129]">成员（{members.length}）</h3>
              {membersLoading ? (
                <p className="mt-2 text-xs text-[#4E5969]">加载中…</p>
              ) : members.length === 0 ? (
                <p className="mt-2 text-xs text-[#4E5969]">暂无成员，把邀请码或链接发给学生吧</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {members.map(m => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1D2129]/[0.06] bg-[#FFFFFF] px-4 py-3 text-sm">
                      <div>
                        <span className="text-[#1D2129]">学生 {m.student_id.slice(-6)}</span>
                        <span className="ml-2 text-xs text-[#4E5969]">{m.source === 'link' ? '链接入班' : '邀请码'}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {m.status === 'pending' ? (
                          <>
                            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-[#D97706]">待审批</span>
                            <button onClick={() => void handleApprove(m.student_id)} className="rounded-lg bg-[#165DFF] px-3 py-1 text-xs font-medium">通过</button>
                          </>
                        ) : (
                          <>
                            <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-xs text-[#00A870]">已入班</span>
                            <button onClick={() => void handleRemove(m.student_id)} className="text-xs text-[#4E5969] hover:text-[#F53F3F]">移出</button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
