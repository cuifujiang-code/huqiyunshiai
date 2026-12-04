import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import MathRenderer from '../components/common/MathRenderer'
import { useAuth } from '../context/AuthContext'
import { fetchQuestions, generateQuestion, saveLessonPlan } from '../lib/teacherApi'
import { fetchStudentAnalytics } from '../lib/teacherStudentAnalyticsApi'
import type { BankQuestion } from '../types/teacher'

const selectCls = 'select-brand w-full'

export default function TeacherLessonPrepPage() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const teacherId = profile?.id ?? ''

  const [bank, setBank] = useState<BankQuestion[]>([])
  const [keyword, setKeyword] = useState('')
  const [title, setTitle] = useState('')
  const [objectives, setObjectives] = useState('')
  const [selected, setSelected] = useState<BankQuestion[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [mixing, setMixing] = useState(false)

  // 可拖拽分栏：左栏宽度（px），拖拽手柄在两栏之间
  const [leftWidth, setLeftWidth] = useState(340)
  const draggingRef = useRef(false)
  const mainRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !mainRef.current) return
      const rect = mainRef.current.getBoundingClientRect()
      const w = e.clientX - rect.left - 20
      setLeftWidth(Math.max(240, Math.min(720, w)))
    }
    const onUp = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  useEffect(() => {
    if (!teacherId) return
    fetchQuestions(teacherId, { pageSize: 100, keyword }).then((d) => setBank(d.items)).catch(() => {})
  }, [teacherId, keyword])

  const addQuestion = (q: BankQuestion) => {
    if (selected.some((s) => s.id === q.id && q.id)) return
    setSelected([...selected, { ...q, source: q.source || '题库' }])
  }

  const handleAiGenerate = async () => {
    setAiLoading(true)
    try {
      const q = await generateQuestion({
        subject: '物理', grade: '八年级', question_type: '应用题',
        difficulty: '中等', knowledge_point: keyword || '综合',
      })
      setSelected([...selected, { ...q, source: 'AI生成' }])
      setMessage('AI 已生成新题并加入备课列表')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'AI 生成失败')
    } finally { setAiLoading(false) }
  }

  /**
   * ★ 学情 → 讲义主干：抓取学情看板的班级高频薄弱知识点，
   *   为每个知识点取一道真实例题（题库优先，缺失时 AI 生成），插入备课列表。
   */
  const handleMixClassMistakes = async () => {
    if (!teacherId) return
    setMixing(true)
    try {
      const subject = bank[0]?.subject || '数学'
      const grade = bank[0]?.grade || '高一'
      const analytics = await fetchStudentAnalytics(subject)
      if (!analytics.success) throw new Error(analytics.message || '学情数据暂不可用')
      const tops = (analytics.topKnowledgePoints || [])
        .filter((x) => x.knowledge_point)
        .slice(0, 3)
      if (!tops.length) {
        setMessage('班级暂无高频错题数据，学生完成诊断后会在这里出现')
        return
      }

      const added: BankQuestion[] = []
      for (const top of tops) {
        const kp = top.knowledge_point
        const found = await fetchQuestions(teacherId, { keyword: kp, pageSize: 2 })
          .catch(() => ({ items: [] as BankQuestion[] }))
        if (found.items?.length) {
          added.push({ ...found.items[0], source: `班级错题 · ${kp}` })
        } else {
          const q = await generateQuestion({
            subject, grade, question_type: '解答题', difficulty: '中等', knowledge_point: kp,
          }).catch(() => null)
          if (q) added.push({ ...q, source: `班级错题 · ${kp}` })
        }
      }

      setSelected((prev) => [
        ...prev,
        ...added.filter((q) => !prev.some((p) => p.id && p.id === q.id)),
      ])
      const summary = tops
        .map((t) => `${t.knowledge_point}（错 ${t.wrongCount} 次 / ${t.studentCount} 人）`)
        .join('、')
      setObjectives((prev) => `${prev ? `${prev}\n` : ''}班级高频错题重点：${summary}`)
      setMessage(`已融入 ${tops.length} 个班级高频薄弱点的针对性例题`)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '融入班级错题失败')
    } finally {
      setMixing(false)
    }
  }

  const handleSave = async () => {
    if (!teacherId || !title.trim()) return
    setSaving(true)
    try {
      await saveLessonPlan(teacherId, {
        title, objectives,
        question_ids: selected.map((q) => q.id!).filter(Boolean),
      })
      setMessage('备课方案已保存')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '保存失败')
    } finally { setSaving(false) }
  }

  return (
    <div className="min-h-screen text-[#1D2129]" style={{ backgroundColor: '#F5F7FA' }}>
      <DashboardHeader title="智能备课" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />
      <main ref={mainRef} className="mx-auto flex max-w-6xl px-5 py-6" style={{ height: 'calc(100vh - 100px)' }}>
        {/* ===== 左栏：题库选题（宽度可拖拽） ===== */}
        <aside className="flex flex-col rounded-[12px] border border-[#1D2129]/[0.06] p-4" style={{ backgroundColor: '#FFFFFF', width: leftWidth, flexShrink: 0 }}>
          <h3 className="text-sm font-semibold mb-3">题库选题</h3>
          <input
            className="input-brand mb-3"
            placeholder="搜索题目关键词…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <div className="flex-1 overflow-y-auto space-y-2">
            {bank.map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => addQuestion(q)}
                className="w-full rounded-[8px] border border-[#1D2129]/[0.06] p-3 text-left text-xs transition hover:border-[#165DFF]/40 cursor-pointer"
              >
                <span className="text-[#4E5969]">{q.question_type} · {q.difficulty} · {q.subject}</span>
                {/* 公式/图片必须走 MathRenderer，禁止裸露 LaTeX 源码或 HTML img 标签 */}
                <div className="mt-1 max-h-[6.5rem] overflow-hidden text-[#1D2129] question-content-render lesson-prep-figure">
                  <MathRenderer
                    text={q.content}
                    latexBlocks={Array.isArray(q.latex_blocks) ? q.latex_blocks : []}
                    className="text-xs leading-relaxed"
                  />
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* ===== 拖拽手柄 ===== */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="拖拽调整左右分栏宽度"
          onMouseDown={(e) => {
            e.preventDefault()
            draggingRef.current = true
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          className="group mx-2 flex w-2 shrink-0 cursor-col-resize items-center justify-center rounded-full transition hover:bg-[#165DFF]/10"
        >
          <div className="h-16 w-[3px] rounded-full bg-[#1D2129]/[0.12] transition group-hover:h-24 group-hover:bg-[#165DFF]/60" />
        </div>

        {/* ===== 右栏：备课编辑区 ===== */}
        <section className="flex-1 flex flex-col rounded-[12px] border border-[#1D2129]/[0.06] p-5" style={{ backgroundColor: '#FFFFFF' }}>
          {message && <p className="mb-3 rounded-[8px] border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-[#165DFF]">{message}</p>}

          {/* 备课名称 + 教学目标 — 紧凑上下 */}
          <input
            className="input-brand mb-2"
            placeholder="备课名称"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <textarea
            className="input-brand mb-4"
            rows={3}
            placeholder="教学目标"
            value={objectives}
            onChange={(e) => setObjectives(e.target.value)}
          />

          {/* 已选题目列表 */}
          <h3 className="text-sm font-semibold mb-2">已选题目（{selected.length}）</h3>
          <div className="flex-1 overflow-y-auto mb-4 space-y-2">
            {selected.map((q, i) => (
              <div key={`${q.id}-${i}`} className="flex items-start justify-between gap-2 rounded-[8px] border border-[#1D2129]/[0.06] p-3 text-sm">
                <div className="min-w-0 flex-1">
                  <span className="text-xs text-[#165DFF]">{q.source}</span>
                  {/* 这里原来是裸 {q.content}：LaTeX 源码和 <img src> 标签会直接暴露给老师 */}
                  <div className="mt-0.5 text-sm leading-relaxed text-[#1D2129] question-content-render lesson-prep-figure">
                    <MathRenderer
                      text={q.content}
                      latexBlocks={Array.isArray(q.latex_blocks) ? q.latex_blocks : []}
                      className="text-sm leading-relaxed"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className="text-[#4E5969] hover:text-[#F53F3F] shrink-0 text-lg leading-none"
                  onClick={() => setSelected(selected.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          {/* 底部操作区 */}
          <div className="mb-3">
            <button type="button" className="btn-secondary w-full" disabled={mixing} onClick={handleMixClassMistakes}>
              {mixing ? '正在抓取班级学情…' : '融入班级高频错题'}
            </button>
          </div>
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" disabled={aiLoading} onClick={handleAiGenerate}>
              {aiLoading ? '生成中…' : 'AI 补充题目'}
            </button>
            <button type="button" className="btn-brand flex-1" disabled={saving} onClick={handleSave}>
              {saving ? '保存中…' : '保存备课'}
            </button>
            <button type="button" className="btn-secondary flex-1" onClick={() => navigate('/teacher/handout-builder')}>
              导出讲义
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}
