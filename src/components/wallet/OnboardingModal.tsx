import { useState } from 'react'
import type { UserRole } from '../../lib/supabase'

interface Props {
  role: UserRole
  onClose: () => void
  onSaved: () => void
  save: (extras: { school?: string; subject?: string; grade?: string; display_name?: string }) => Promise<void>
}

const SUBJECTS = ['数学', '语文', '英语', '物理', '化学', '生物', '历史', '地理', '政治']
const GRADES = ['高一上', '高一下', '高二上', '高二下', '高三上', '高三下']

export default function OnboardingModal({ role, onClose, onSaved, save }: Props) {
  const [school, setSchool] = useState('')
  const [subject, setSubject] = useState(role === 'teacher' ? '数学' : '')
  const [grade, setGrade] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const isTeacher = role === 'teacher'
  const isParent = role === 'parent'

  const handleSave = async () => {
    setError('')
    if (isTeacher && !school.trim()) { setError('请填写学校，便于生成校情画像'); return }
    if (!isParent && !subject) { setError('请选择学科'); return }
    if (!isParent && !grade) { setError('请选择年级'); return }
    setSaving(true)
    try {
      await save({
        school: isTeacher ? school.trim() : '',
        subject: isParent ? '' : subject,
        grade: isParent ? '' : grade,
        display_name: displayName.trim() || (isTeacher ? '老师' : isParent ? '家长' : '同学'),
      })
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-white/80 px-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-blue-500/25 bg-white p-7 shadow-2xl shadow-blue-900/30">
        <div className="mb-1 text-xs font-medium uppercase tracking-widest text-[#0A9FCF]">完善资料 · 让画像更懂你</div>
        <h3 className="text-xl font-bold text-[#1D2129]">
          {isTeacher ? '老师，请告诉我们您的学校与学科' : isParent ? '家长，完善孩子的基础信息' : '同学，选择你的年级与学科'}
        </h3>
        <p className="mt-2 text-xs text-[#86909C]">信息将用于考情画像与推送更精准的教研内容，可在个人中心修改。</p>

        <div className="mt-6 space-y-4">
          {isTeacher && (
            <div>
              <label className="mb-1.5 block text-sm text-[#4E5969]">所在学校</label>
              <input value={school} onChange={(e) => setSchool(e.target.value)} placeholder="如：金华市第一中学"
                className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-2.5 text-[#1D2129] outline-none focus:border-blue-500" />
            </div>
          )}
          {!isParent && (
            <>
              <div>
                <label className="mb-1.5 block text-sm text-[#4E5969]">{isTeacher ? '任教学科' : '主攻学科'}</label>
                <div className="flex flex-wrap gap-2">
                  {SUBJECTS.map((s) => (
                    <button key={s} type="button" onClick={() => setSubject(s)}
                      className={`rounded-lg border px-3 py-1.5 text-xs transition ${subject === s ? 'border-cyan-400 bg-cyan-500/15 text-[#0A9FCF]' : 'border-[#E5E6EB] text-[#4E5969] hover:border-[#E5E6EB]'}`}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-sm text-[#4E5969]">年级</label>
                <div className="flex flex-wrap gap-2">
                  {GRADES.map((g) => (
                    <button key={g} type="button" onClick={() => setGrade(g)}
                      className={`rounded-lg border px-3 py-1.5 text-xs transition ${grade === g ? 'border-blue-400 bg-blue-500/15 text-[#165DFF]' : 'border-[#E5E6EB] text-[#4E5969] hover:border-[#E5E6EB]'}`}>
                      {g}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div>
            <label className="mb-1.5 block text-sm text-[#4E5969]">昵称（选填）</label>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={isTeacher ? '王老师' : isParent ? '家长' : '同学'}
              className="w-full rounded-xl border border-[#E5E6EB] bg-white/80 px-4 py-2.5 text-[#1D2129] outline-none focus:border-blue-500" />
          </div>
          {error && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-[#F53F3F]">{error}</p>}
        </div>

        <div className="mt-7 flex gap-3">
          <button onClick={onClose} className="flex-1 rounded-xl border border-[#E5E6EB] px-4 py-2.5 text-sm text-[#4E5969] hover:border-[#E5E6EB]">稍后填写</button>
          <button onClick={handleSave} disabled={saving} className="flex-1 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60">
            {saving ? '保存中…' : '保存并进入'}
          </button>
        </div>
      </div>
    </div>
  )
}
