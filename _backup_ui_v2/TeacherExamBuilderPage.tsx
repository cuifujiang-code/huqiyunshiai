import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import MathRenderer from '../components/common/MathRenderer'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'
import { useQuestionBasket } from '../context/QuestionBasketContext'
import QuestionBasket from '../components/batch/QuestionBasket'
import { exportHtmlAsWord, questionsToHtml } from '../lib/exportDoc'
import { exportToPdf } from '../lib/exportPdf'
import { exportExamToDocx } from '../lib/examExport'
import { buildExam, fetchIntentTags, replaceExamQuestion, type IntentTag } from '../lib/teacherApi'
import { builtExamToLayoutData, saveLayoutExamData } from '../types/examLayout'
import type { BuiltExam, ExamTypeRow } from '../types/teacher'
import { SUBJECT_QUESTION_TYPES, TEACHER_GRADES, TEACHER_SUBJECTS, btnPrimary, btnSecondary, inputClass } from '../types/teacher'

const defaultRow = (): ExamTypeRow => ({
  question_type: '选择题',
  count: 5,
  scorePerQuestion: 3,
  difficultyMix: [2, 2, 1],
})

export default function TeacherExamBuilderPage() {
  const { profile } = useAuth()
  const { guard } = useWallet()
  const teacherId = profile?.id ?? ''
  const navigate = useNavigate()
  const previewRef = useRef<HTMLDivElement>(null)

  const [title, setTitle] = useState('单元测试卷')
  const [subject, setSubject] = useState('物理')
  const [grade, setGrade] = useState('八年级')
  const [rows, setRows] = useState<ExamTypeRow[]>([defaultRow()])
  const [knowledgeCoverage, setKnowledgeCoverage] = useState('')
  const [intentTags, setIntentTags] = useState<IntentTag[]>([])
  const [intentFilter, setIntentFilter] = useState('')
  const [exam, setExam] = useState<BuiltExam | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [expandedQuestions, setExpandedQuestions] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState<'docx' | 'pdf' | null>(null)
  const [replacingKey, setReplacingKey] = useState<string | null>(null)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<{ content: string; answer: string; analysis: string } | null>(null)
  const { count: basketCount } = useQuestionBasket()

  const buildConfig = () => ({ title, subject, grade, knowledgeCoverage, intentFilter, typeDistribution: rows })

  /** 换一题：同题型同难度重抽，保留题号与分值 */
  const handleReplaceQuestion = async (sectionIndex: number, questionIndex: number) => {
    if (!exam || !teacherId) return
    const sec = exam.sections[sectionIndex]
    const q = sec.questions[questionIndex]
    const key = `${sectionIndex}-${questionIndex}`
    setReplacingKey(key)
    try {
      const allIds = exam.sections.flatMap((s) => s.questions.map((x) => String(x.id || x.content_md5 || x.content || '')))
      const replacement = await replaceExamQuestion(teacherId, buildConfig(), {
        question_type: sec.question_type,
        difficulty: q.difficulty,
        // 同知识点 + 同难度优先，后端逐级放宽但仍保持同题型
        knowledge_point: (q as typeof q & { knowledge_point?: string; kp?: string }).knowledge_point
          || (q as typeof q & { kp?: string }).kp || '',
        excludeIds: allIds.filter((id) => id !== String(q.id || q.content_md5 || q.content || '')),
      })
      if (!replacement) {
        setMessage('题库中暂无同类型可替换题，请手动编辑题干')
        return
      }
      setExam((prev) => {
        if (!prev) return prev
        const next = { ...prev, sections: prev.sections.map((s) => ({ ...s, questions: [...s.questions] })) }
        const target = next.sections[sectionIndex].questions[questionIndex]
        next.sections[sectionIndex].questions[questionIndex] = {
          ...target,
          content: replacement.content,
          options: Array.isArray(replacement.options) ? replacement.options : [],
          answer: replacement.answer || '',
          analysis: replacement.analysis || '',
          knowledge_point: replacement.knowledge_point || target.knowledge_point,
          difficulty: replacement.difficulty || target.difficulty,
          source: replacement.source || '题库替换',
          id: replacement.id || target.id,
        }
        next.totalScore = next.sections.reduce((sum, s) => sum + s.questions.reduce((a, x) => a + (x.score || 0), 0), 0)
        return next
      })
      setMessage('已替换为一道同类型题')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '换一题失败')
    } finally {
      setReplacingKey(null)
    }
  }

  /** 编辑单题：弹窗改题干/答案/解析 */
  const openEditQuestion = (sectionIndex: number, questionIndex: number) => {
    const q = exam?.sections[sectionIndex]?.questions[questionIndex]
    if (!q) return
    setEditingKey(`${sectionIndex}-${questionIndex}`)
    setEditDraft({ content: q.content || '', answer: q.answer || '', analysis: q.analysis || '' })
  }
  const saveQuestionEdit = () => {
    if (!exam || !editingKey || !editDraft) return
    const [si, qi] = editingKey.split('-').map(Number)
    setExam((prev) => {
      if (!prev) return prev
      const next = { ...prev, sections: prev.sections.map((s) => ({ ...s, questions: [...s.questions] })) }
      next.sections[si].questions[qi] = { ...next.sections[si].questions[qi], ...editDraft }
      return next
    })
    setEditingKey(null)
    setEditDraft(null)
    setMessage('题目已更新（导出前请先保存或导出试卷）')
  }

  // 加载主脑考察意图标签（清洗产物，供「按考察意图组卷」筛选）
  useEffect(() => {
    fetchIntentTags().then(setIntentTags).catch(() => setIntentTags([]))
  }, [])

  // 根据学科获取题型列表
  const questionTypes = SUBJECT_QUESTION_TYPES[subject] || ['选择题', '填空题', '解答题']

  const totalScore = rows.reduce((s, r) => s + r.count * r.scorePerQuestion, 0)

  const handleBuild = async () => {
    if (!teacherId) return
    // 商业闭环：智能组卷（+ Word 下载权益）扣 5 积分，月卡用户免费
    if (!(await guard('exam_build_docx'))) return
    setLoading(true)
    setMessage(null)
    try {
      const result = await buildExam(teacherId, {
        title,
        subject,
        grade,
        knowledgeCoverage,
        intentFilter,
        typeDistribution: rows,
      })
      setExam(result)
      setMessage(intentFilter ? `已按「${intentFilter}」组卷，抽取 ${result.sections.reduce((s, sec) => s + sec.questions.length, 0)} 道经典题` : '组卷成功')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '组卷失败')
    } finally {
      setLoading(false)
    }
  }

  const toggleExpand = (qid: string) => {
    setExpandedQuestions((prev) => {
      const next = new Set(prev)
      if (next.has(qid)) next.delete(qid)
      else next.add(qid)
      return next
    })
  }

  /** 组卷 → 导出用的统一数据结构 */
  const buildExportPayload = () => ({
    title: exam!.title,
    meta: {
      subject: exam!.subject,
      grade: exam!.grade,
      totalScore: exam!.totalScore,
    },
    sections: exam!.sections.map((sec) => ({
      question_type: sec.question_type,
      title: (sec as typeof sec & { title?: string }).title,
      scorePerQuestion: (sec as typeof sec & { scorePerQuestion?: number }).scorePerQuestion,
      showAnswer: false,
      showAnalysis: false,
      questions: sec.questions.map((q) => {
        const intentTag = (q as typeof q & { intent_tag?: string }).intent_tag
        const intentDetail = (q as typeof q & { intent_detail?: string }).intent_detail
        const intentBanner = intentTag
          ? `【考察意图：${intentTag}】${intentDetail ? '\n' + intentDetail : ''}\n\n`
          : ''
        return {
          number: q.number,
          content: q.content,
          options: q.options || [],
          answer: q.answer || '',
          // 解析上方前置考察意图标注（Word/PDF 导出均可见）
          analysis: intentBanner + (q.analysis || ''),
          score: q.score,
        }
      }),
    })),
  })

  /** 导出 Word：服务端生成真 .docx，公式为 Word 原生 OMML（可双击编辑） */
  const handleExportDocx = async () => {
    setExporting('docx')
    setMessage(null)
    try {
      const n = await exportExamToDocx(buildExportPayload(), exam!.title)
      setMessage(`Word 导出成功，含 ${n} 个可编辑公式`)
    } catch (e) {
      setMessage(`Word 导出失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setExporting(null)
    }
  }

  /** 导出 PDF：服务端 Puppeteer 渲染，真实可选中文字 + 矢量公式 */
  const handleExportPdf = async () => {
    if (!previewRef.current) return
    setExporting('pdf')
    setMessage(null)
    try {
      const html = previewRef.current.innerHTML
      const apiBase = import.meta.env.VITE_TEACHER_API_URL || window.location.origin
      const res = await fetch(`${apiBase}/api/teacher/books/export-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: `<div style="padding:24px;font-family:'Microsoft YaHei',SimSun,serif;font-size:14px;line-height:1.9;color:#111">${html}</div>`,
          title: exam!.title,
          coverStyle: 'none',
          outline: [],
        }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }))
        throw new Error(err.error || `HTTP ${res.status}`)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${exam!.title}.pdf`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      setMessage('PDF 导出成功（真实文本 + 矢量公式）')
    } catch (e) {
      setMessage(`PDF 导出失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setExporting(null)
    }
  }

  // 修改题型时自动同步第一个题型的下拉选项
  const updateRowType = (i: number, newType: string) => {
    const n = [...rows]
    n[i].question_type = newType
    setRows(n)
  }

  return (
    <div className="min-h-screen text-[#E8ECF3]" style={{ backgroundColor: '#121722' }}>
      <DashboardHeader title="智能组卷" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />
      <main className="mx-auto flex max-w-6xl gap-6 px-5 py-6" style={{ height: 'calc(100vh - 100px)' }}>
        {message && <p className="mb-4 text-sm text-blue-300">{message}</p>}
        <div className="flex gap-6 w-full h-full">
          {/* ===== 左侧：组卷配置 (60%) ===== */}
          <section className="flex flex-col w-[60%] rounded-[12px] border border-white/[0.06] p-5" style={{ backgroundColor: '#1C2332' }}>
            <h3 className="text-sm font-semibold mb-4">📄 组卷配置</h3>
            {basketCount > 0 && (
              <p className="mb-4 rounded-[8px] border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm text-cyan-300">
                试题篮中有 <strong>{basketCount}</strong> 道题目，可直接用于组卷
              </p>
            )}
            {/* 标题 + 学科年级 — 横向一行 */}
            <div className="flex gap-3 mb-3">
              <input className="input-brand flex-1" placeholder="试卷名称" value={title} onChange={(e) => setTitle(e.target.value)} />
              <select className="select-brand w-[110px]" value={subject} onChange={(e) => { setSubject(e.target.value); const types = SUBJECT_QUESTION_TYPES[e.target.value] || ['选择题']; setRows([{ ...defaultRow(), question_type: types[0] }]) }}>
                {TEACHER_SUBJECTS.map((s) => <option key={s}>{s}</option>)}
              </select>
              <select className="select-brand w-[100px]" value={grade} onChange={(e) => setGrade(e.target.value)}>
                {TEACHER_GRADES.map((g) => <option key={g}>{g}</option>)}
              </select>
            </div>
            {/* 知识点 */}
            <input className="input-brand mb-3" placeholder="知识点覆盖（选填，逗号分隔）" value={knowledgeCoverage} onChange={(e) => setKnowledgeCoverage(e.target.value)} />

            {/* ★ 按考察意图组卷（主脑深度标签） */}
            <div className="mb-4 rounded-[8px] border border-indigo-500/30 bg-indigo-500/5 px-3 py-2">
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
                <span>🎯</span> 按考察意图组卷
                <span className="font-normal text-[#8A94A9]">（教研级深度标签，从清洗题库直选经典题）</span>
              </label>
              <select className="select-brand w-full" value={intentFilter} onChange={(e) => setIntentFilter(e.target.value)}>
                <option value="">— 不按意图筛选（常规组卷）—</option>
                {intentTags.map((t) => (
                  <option key={t.method} value={t.method}>
                    {t.method}（{t.count} 题 · 深度 {t.depth}）
                  </option>
                ))}
              </select>
              {intentFilter && (
                <p className="mt-1.5 text-[11px] text-indigo-300/80">
                  将抽取带「{intentFilter}」标签的经典题，零 AI 调用、直接命中沉淀题库
                </p>
              )}
            </div>

            {/* 题型配置 — 紧凑 */}
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-[#8A94A9]">题型分布</p>
              <p className="text-xs text-[#2584FF] font-semibold">总分 {totalScore}</p>
            </div>
            <div className="flex-1 overflow-y-auto mb-4 space-y-2">
              {rows.map((row, i) => (
                <div key={i} className="flex gap-2 items-center">
                  <select className="select-brand flex-1" value={row.question_type} onChange={(e) => updateRowType(i, e.target.value)}>
                    {questionTypes.map((t) => <option key={t}>{t}</option>)}
                  </select>
                  <input type="number" className="input-brand w-[70px]" placeholder="题数" min={1} value={row.count} onChange={(e) => { const n = [...rows]; n[i].count = Math.max(1, +e.target.value || 1); setRows(n) }} />
                  <input type="number" className="input-brand w-[70px]" placeholder="分值" min={1} value={row.scorePerQuestion} onChange={(e) => { const n = [...rows]; n[i].scorePerQuestion = Math.max(1, +e.target.value || 1); setRows(n) }} />
                  <button type="button" className="text-[#8A94A9] hover:text-red-400 text-lg shrink-0" onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>
                </div>
              ))}
              {/* ★ 难度梯度强控：三档配比合计必须等于题数，否则给出提示 */}
              {rows.map((row, i) => {
                const mixSum = (row.difficultyMix || []).reduce((a, b) => a + (Number(b) || 0), 0)
                const matched = mixSum === row.count
                return (
                  <div key={`mix-${i}`} className="rounded-[8px] border border-white/[0.05] bg-white/[0.02] px-3 py-2">
                    <div className="mb-1.5 flex items-center gap-2 text-[11px] text-[#8A94A9]">
                      <span>{row.question_type} 难度梯度</span>
                      <span className={matched ? 'text-emerald-400' : 'text-amber-400'}>
                        合计 {mixSum} / {row.count} 题{matched ? ' ✓' : '（将按比例自动归一）'}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      {['基础', '中等', '拔高'].map((label, di) => (
                        <label key={label} className="flex flex-1 items-center gap-1 text-[11px] text-[#8A94A9]">
                          {label}
                          <input
                            type="number"
                            min={0}
                            className="input-brand w-full"
                            value={row.difficultyMix?.[di] ?? 0}
                            onChange={(e) => {
                              const n = [...rows]
                              const next = [...(n[i].difficultyMix || [0, 0, 0])]
                              next[di] = Math.max(0, +e.target.value || 0)
                              n[i] = { ...n[i], difficultyMix: next }
                              setRows(n)
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })}
              <button type="button" className="btn-secondary text-xs w-full" onClick={() => setRows([...rows, defaultRow()])}>+ 添加题型</button>
            </div>
            {/* 通栏蓝色生成按钮 */}
            <button type="button" className="btn-brand w-full py-3 text-base" disabled={loading} onClick={handleBuild}>
              {loading ? '组卷中…' : '智能生成试卷'}
            </button>
          </section>

          {/* ===== 右侧：试卷预览 (40%) ===== */}
          <section className="flex flex-col w-[40%] rounded-[12px] border border-white/[0.06] bg-[#fdfcf8] text-black p-6 relative overflow-hidden shadow-[0_18px_45px_rgba(0,0,0,0.42)]">
            {!exam ? (
              <div className="flex flex-col items-center justify-center h-full text-center">
                <p className="text-slate-400 text-sm mb-4">配置参数生成试卷</p>
                <button type="button" className="btn-brand text-sm px-5 py-2.5" onClick={handleBuild} disabled={loading}>
                  前往选题
                </button>
              </div>
            ) : (
              <>
                <div ref={previewRef} id="exam-builder-preview" className="flex-1 overflow-auto">
                  <h1 className="text-center text-xl font-bold">{exam.title}</h1>
                  <p className="mt-2 text-center text-sm text-slate-500">
                    {exam.grade}{exam.subject} · 满分 {exam.totalScore}分
                  </p>
                  {exam.sections.map((sec, sectionIndex) => (
                    <div key={sec.question_type} className="mt-9">
                      <h2 className="mb-2 border-b border-slate-200 pb-1 font-semibold text-slate-700">
                        {sec.question_type}（{sec.questions.length}题，共{sec.questions.reduce((s, q) => s + (q.score || 0), 0)}分）
                      </h2>
                      {sec.questions.map((q, questionIndex) => {
                        const qid = `${sec.question_type}_${q.number}_${questionIndex}`
                        const expanded = expandedQuestions.has(qid)
                        return (
                          <div key={qid} className="mt-7 border-b border-slate-200/70 pb-6">
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5 shrink-0 cursor-pointer select-none text-xs text-slate-400" onClick={() => toggleExpand(qid)}>{expanded ? '▼' : '▶'}</span>
                              <div className="min-w-0 flex-1 cursor-pointer" onClick={() => toggleExpand(qid)}>
                                <p className="text-sm leading-loose" style={{ textIndent: '2em' }}>
                                  <strong>{q.number}.</strong>（{q.score}分）
                                  <MathRenderer text={q.content || '（该题暂无题干，请换一题或点编辑补充）'} className="text-sm" />
                                </p>
                              </div>
                              {/* ★ 单题微调：换一题 / 编辑 */}
                              <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  title="从题库换一道同类型题"
                                  disabled={replacingKey === `${sectionIndex}-${questionIndex}`}
                                  onClick={() => handleReplaceQuestion(sectionIndex, questionIndex)}
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-600 transition hover:border-blue-400 hover:text-blue-600 disabled:opacity-50"
                                >
                                  {replacingKey === `${sectionIndex}-${questionIndex}` ? '换题中…' : '🔄 换一题'}
                                </button>
                                <button
                                  type="button"
                                  title="修改题干 / 答案 / 解析"
                                  onClick={() => openEditQuestion(sectionIndex, questionIndex)}
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-600 transition hover:border-blue-400 hover:text-blue-600"
                                >
                                  ✏️ 编辑
                                </button>
                              </div>
                            </div>
                            {expanded && (
                              <div className="ml-6 mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
                                {/* ★ 考察意图：醒目标注（主脑深度标签） */}
                                {((q as typeof q & { intent_tag?: string }).intent_tag) && (
                                  <div className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-2">
                                    <div className="font-semibold text-indigo-700">
                                      考察意图：{(q as typeof q & { intent_tag?: string }).intent_tag}
                                      {(q as typeof q & { intent_depth?: number }).intent_depth
                                        ? ` · 深度 ${(q as typeof q & { intent_depth?: number }).intent_depth}/5`
                                        : ''}
                                    </div>
                                    {(q as typeof q & { intent_detail?: string }).intent_detail && (
                                      <div className="mt-1 text-[11px] leading-relaxed text-indigo-600/90">
                                        {(q as typeof q & { intent_detail?: string }).intent_detail}
                                      </div>
                                    )}
                                  </div>
                                )}
                                {q.options && q.options.length > 0 && (
                                  <div>
                                    <span className="font-semibold text-slate-500">选项：</span>
                                    <div className="mt-1 grid grid-cols-2 gap-1">
                                      {q.options.map((opt, oi) => (<span key={oi} className="text-slate-700"><MathRenderer text={opt} /></span>))}
                                    </div>
                                  </div>
                                )}
                                <div><span className="font-semibold text-green-600">答案：</span><MathRenderer text={q.answer} /></div>
                                {q.analysis && q.analysis !== '暂无' && (
                                  <div><span className="font-semibold text-blue-600">解析：</span><MathRenderer text={q.analysis} /></div>
                                )}
                                <div className="flex gap-3 text-slate-400">
                                  <span>知识点：{q.knowledge_point || '未分类'}</span>
                                  <span>难度：{q.difficulty}</span>
                                  <span>试题来源：{q.source}</span>
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
                {/* 悬浮"一键排版"按钮 */}
                <div className="absolute bottom-4 right-4 flex gap-2">
                  <button type="button" className="btn-brand text-xs px-3 py-2" onClick={() => { saveLayoutExamData(builtExamToLayoutData(exam)); navigate('/teacher/exam-layout', { state: { exam } }) }}>
                    一键排版
                  </button>
                  <button type="button" className="btn-secondary text-xs px-3 py-2" onClick={handleExportDocx} disabled={!!exporting}>
                    {exporting === 'docx' ? '导出中…' : '导出Word'}
                  </button>
                  <button type="button" className="btn-secondary text-xs px-3 py-2" onClick={handleExportPdf} disabled={!!exporting}>
                    {exporting === 'pdf' ? '导出中…' : '导出PDF'}
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      </main>
      {/* ★ 单题编辑弹窗：修改题干 / 答案 / 解析，改完立即反映到预览与导出 */}
      {editingKey && editDraft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setEditingKey(null)}>
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-4 text-lg font-semibold">编辑试卷中的题目</h3>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-slate-500">题干（支持 $...$ LaTeX）</label>
                <textarea
                  className="w-full rounded border border-slate-300 p-2 text-sm"
                  rows={4}
                  value={editDraft.content}
                  onChange={(e) => setEditDraft({ ...editDraft, content: e.target.value })}
                />
                <div className="mt-1 rounded bg-slate-50 p-2 text-sm">
                  <MathRenderer text={editDraft.content} className="text-sm" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500">正确答案</label>
                <input
                  className="w-full rounded border border-slate-300 p-2 text-sm"
                  value={editDraft.answer}
                  onChange={(e) => setEditDraft({ ...editDraft, answer: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-500">解析（支持 LaTeX）</label>
                <textarea
                  className="w-full rounded border border-slate-300 p-2 text-sm"
                  rows={3}
                  value={editDraft.analysis}
                  onChange={(e) => setEditDraft({ ...editDraft, analysis: e.target.value })}
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="rounded border border-slate-300 px-4 py-1.5 text-sm" onClick={() => setEditingKey(null)}>取消</button>
              <button type="button" className="rounded bg-blue-600 px-4 py-1.5 text-sm text-white" onClick={saveQuestionEdit}>保存修改</button>
            </div>
          </div>
        </div>
      )}
      <QuestionBasket />
    </div>
  )
}
