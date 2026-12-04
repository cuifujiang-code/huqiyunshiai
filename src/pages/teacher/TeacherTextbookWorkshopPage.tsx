/**
 * 教辅书工坊 · 教师端
 *
 * 三段式工作流：
 *   ① 上传 Word/MD + 参数  →  ② 异步进度面板  →  ③ 结构化预览 + 待核对 + 导出
 *
 * 设计要点：
 *   - 深色 SaaS 风格（#F5F7FA / #FFFFFF），与教师端其他页面一致
 *   - 移动端：单列堆叠、拖拽区自适应、核对卡片纵向排列
 *   - 待核对题目带黄色警告角标，突出人工把关价值
 *   - 公式复用 MathRenderer（$...$）、解析复用 MarkdownContent
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import DashboardHeader from '../../components/layout/DashboardHeader'
import MathRenderer from '../../components/common/MathRenderer'
import MarkdownContent from '../../components/common/MarkdownContent'
import MathLiveDialog from '../../components/editor/MathLiveDialog'
import { useAuth } from '../../context/AuthContext'
import { fileToBase64 } from '../../lib/fileBase64'
import {
  generateTextbook,
  fetchTextbookStatus,
  fetchTextbookDoc,
  saveTextbookAnswer,
  deriveTextbookAnswer,
  downloadTextbookDocx,
  publishTextbook,
  type TextbookDoc,
  type TextbookChapter,
  type TextbookQuestion,
  type ReviewItem,
  type TextbookStatus,
} from '../../lib/teacherTextbookApi'
import { fetchTeacherClasses } from '../../lib/classApi'

type Phase = 'upload' | 'processing' | 'result'

const STAGES = [
  { key: 'parse', label: '解析文档结构', icon: '📄' },
  { key: 'extract', label: 'AI 智能提取知识点', icon: '🧠' },
  { key: 'export', label: '渲染原生公式并排版', icon: '📝' },
  { key: 'done', label: '完成', icon: '✅' },
]

const STAGE_ORDER = ['queued', 'parse', 'extract', 'export', 'done']

export default function TeacherTextbookWorkshopPage() {
  const { profile } = useAuth()
  const teacherId = profile?.id ?? ''

  const [phase, setPhase] = useState<Phase>('upload')
  const [file, setFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [withAnswers, setWithAnswers] = useState(false)
  const [error, setError] = useState('')

  // 进度态
  const [taskId, setTaskId] = useState('')
  const [stage, setStage] = useState('queued')
  const [progress, setProgress] = useState(0)
  const [progressMsg, setProgressMsg] = useState('')
  const [resultTitle, setResultTitle] = useState('')

  // 结果态
  const [doc, setDoc] = useState<TextbookDoc | null>(null)
  const [markdown, setMarkdown] = useState('')
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>([])
  const [activeTab, setActiveTab] = useState<'structure' | 'markdown'>('structure')
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({})
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [analyses, setAnalyses] = useState<Record<string, string>>({})
  const [savingId, setSavingId] = useState('')
  const [derivingId, setDerivingId] = useState('')
  // 公式编辑器：记录当前正在编辑的「题目 id + 字段」，把 MathLive 弹窗接回输入区
  const [mathTarget, setMathTarget] = useState<{ id: string; field: 'answer' | 'analysis'; latex: string } | null>(null)
  // 待核对区分页加载：一次只渲染一页，滚动到底部再加载，避免 63 道题一次性挂载卡顿
  const REVIEW_PAGE_SIZE = 12
  const [reviewVisibleCount, setReviewVisibleCount] = useState(REVIEW_PAGE_SIZE)
  const [exporting, setExporting] = useState(false)
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set())
  // 发布为班级讲义
  const [publishing, setPublishing] = useState(false)
  const [shareInfo, setShareInfo] = useState<{ shareCode: string; sharePath: string; classCreated?: number } | null>(null)
  const [className, setClassName] = useState('')
  const [classId, setClassId] = useState('')
  const [classes, setClasses] = useState<{ id: string; name: string }[]>([])
  const [publishNotice, setPublishNotice] = useState('')

  const fileInputRef = useRef<HTMLInputElement>(null)
  const pollTimerRef = useRef<number | null>(null)
  const resultTitleRef = useRef('')

  // 清理轮询定时器
  useEffect(() => () => {
    if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current)
  }, [])

  // 待核对题目变化时重置分页（换书稿 / 重新解析）
  useEffect(() => { setReviewVisibleCount(REVIEW_PAGE_SIZE) }, [reviewItems])

  // 支持 ?taskId=xxx 直接恢复已有讲义结果（刷新/分享链接也能回到结果态）
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('taskId')
    if (!id) return
    setTaskId(id)
    // 延后一拍，确保 pollStatusRef 已赋值
    const t = window.setTimeout(() => { void pollStatusRef.current(id) }, 0)
    return () => window.clearTimeout(t)
  }, [])

  // 拉取班级列表供定向分发下拉使用
  useEffect(() => {
    if (!teacherId) return
    let cancelled = false
    fetchTeacherClasses(teacherId).then(list => {
      if (!cancelled) setClasses(list.map(c => ({ id: c.id, name: c.name })))
    }).catch(() => { /* 静默降级 */ })
    return () => { cancelled = true }
  }, [teacherId])

  const pickFile = useCallback((f?: File | null) => {
    if (!f) return
    const ext = f.name.toLowerCase()
    if (!ext.endsWith('.docx') && !ext.endsWith('.md') && !ext.endsWith('.txt')) {
      setError('仅支持 Word（.docx）或 Markdown（.md / .txt）文件')
      return
    }
    if (f.size > 40 * 1024 * 1024) {
      setError('文件不能超过 40MB')
      return
    }
    setFile(f)
    setError('')
  }, [])

  const handleGenerate = async () => {
    if (!teacherId) { setError('请先登录教师账号'); return }
    if (!file) { setError('请先选择讲义文件'); return }
    setError('')
    setPhase('processing')
    setStage('queued')
    setProgress(0)
    setProgressMsg('正在上传讲义…')

    try {
      const isDocx = file.name.toLowerCase().endsWith('.docx')
      const base64 = await fileToBase64(file)
      const { taskId: newTaskId, pollIntervalMs } = await generateTextbook({
        teacherId,
        fileName: file.name,
        sourceType: isDocx ? 'docx' : 'md',
        ...(isDocx ? { fileBase64: base64 } : { content: new TextDecoder().decode(base64ToBytes(base64)) }),
        withExerciseAnswers: withAnswers,
      })
      setTaskId(newTaskId)
      const fallbackTitle = file.name.replace(/\.(docx|md|txt)$/i, '')
      setResultTitle(fallbackTitle)
      resultTitleRef.current = fallbackTitle
      pollStatusRef.current(newTaskId, pollIntervalMs)
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败')
      setPhase('upload')
    }
  }

  const pollStatusRef = useRef<(id: string, interval: number) => Promise<void>>(async () => {})
  pollStatusRef.current = async (id: string, interval: number) => {
    try {
      const s = await fetchTextbookStatus(id)
      setStage(s.stage)
      setProgress(s.progress)
      setProgressMsg(s.message)

      if (s.status === 'success') {
        setReviewItems(s.result?.reviewItems || [])
        const title = s.result?.title || resultTitleRef.current
        setResultTitle(title)
        resultTitleRef.current = title
        const full = await fetchTextbookDoc(id)
        if (full) {
          setDoc(full.doc)
          setMarkdown(full.markdown || '')
          setResultTitle(full.title || title)
          resultTitleRef.current = full.title || title
          // 用 doc 重新计算待核对项（status 的 reviewItems 可能为空，如进程重启恢复）
          if (!s.result?.reviewItems?.length) {
            setReviewItems(collectReview(full.doc))
          }
        }
        setPhase('result')
        return
      }
      if (s.status === 'failed') {
        setError(s.error || s.message || '生成失败')
        setPhase('upload')
        return
      }
      pollTimerRef.current = window.setTimeout(() => pollStatusRef.current(id, interval), interval)
    } catch (e) {
      setError(e instanceof Error ? e.message : '查询进度失败')
      setPhase('upload')
    }
  }

  const handleSaveAnswer = async (item: ReviewItem) => {
    const answer = answers[item.id] ?? item.answer
    if (!answer.trim()) { setError('答案不能为空'); return }
    setSavingId(item.id)
    try {
      const updated = await saveTextbookAnswer({
        taskId, questionId: item.id, answer,
        analysis: analyses[item.id] || undefined,
      })
      if (updated) setDoc(updated)
      setSavedIds((prev) => new Set(prev).add(item.id))
      setReviewItems((prev) => prev.filter((x) => x.id !== item.id))
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSavingId('')
    }
  }

  const handleDerive = async (item: ReviewItem) => {
    setDerivingId(item.id)
    try {
      const r = await deriveTextbookAnswer({ taskId, questionId: item.id })
      setAnswers((prev) => ({ ...prev, [item.id]: r.answer }))
      setAnalyses((prev) => ({ ...prev, [item.id]: r.analysis }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI 推导失败')
    } finally {
      setDerivingId('')
    }
  }

  const handleExport = async () => {
    setExporting(true)
    try {
      await downloadTextbookDocx(taskId, resultTitle)
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const handlePublish = async () => {
    setPublishing(true)
    setError('')
    setPublishNotice('')
    try {
      const r = await publishTextbook({
        teacherId, taskId, className: className.trim(), classId,
      })
      setShareInfo({ shareCode: r.shareCode, sharePath: r.sharePath, classCreated: r.classCreated })
      setPublishNotice(classId
        ? `已分发到班级，${r.classCreated || 0} 名学生自动收到讲义，无需领取。也可把下方分享码发给非本班学生。`
        : '发布成功！把下方链接或分享码发给学生，学生即可在「我的讲义」中领取。')
    } catch (e) {
      setError(e instanceof Error ? e.message : '发布失败')
    } finally {
      setPublishing(false)
    }
  }

  const handleReset = () => {
    if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current)
    setPhase('upload')
    setFile(null)
    setDoc(null)
    setMarkdown('')
    setTaskId('')
    setReviewItems([])
    setShareInfo(null)
    setPublishNotice('')
    setAnswers({})
    setAnalyses({})
    setSavedIds(new Set())
    setProgress(0)
    setError('')
  }

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader
        title="教辅书工坊"
        subtitle="AI 结构化讲义 · 原生公式 · 讲练分离"
        backTo="/teacher/dashboard"
        featureNavRole="teacher"
      />

      <main className="mx-auto max-w-[1400px] space-y-6 px-4 py-6 sm:px-6">
        {/* 页头 */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-[#1D2129] sm:text-3xl">📚 教辅书工坊</h1>
            <p className="mt-1 text-sm text-[#4E5969]">
              上传讲义，AI 自动拆解为知识点 / 例题 / 练习，公式转为 Word 原生 OMML（可双击编辑）
            </p>
          </div>
          {phase !== 'upload' && (
            <button
              onClick={handleReset}
              className="btn-secondary self-start rounded-[8px] border border-[#E5E6EB] px-4 py-2 text-sm transition hover:border-[#165DFF] hover:text-[#165DFF]"
            >
              ＋ 新建书稿
            </button>
          )}
        </div>

        {/* 错误条 */}
        {error && (
          <div className="rounded-[8px] border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-[#F53F3F]">
            ⚠️ {error}
          </div>
        )}

        {/* ══════ 阶段 1：上传 ══════ */}
        {phase === 'upload' && (
          <section className="space-y-6">
            <div className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5 sm:p-6">
              <h2 className="mb-4 text-base font-semibold">① 上传讲义</h2>
              <div
                role="button"
                tabIndex={0}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]) }}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click() }}
                className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition sm:p-12 ${
                  dragOver
                    ? 'border-cyan-400 bg-cyan-500/10'
                    : 'border-[#1D2129]/[0.12] bg-[#F5F7FA]/60 hover:border-[#165DFF] hover:bg-[#165DFF]/5'
                }`}
              >
                <div className="mb-3 text-4xl">📄</div>
                <p className="text-base font-medium text-[#1D2129]">
                  {file ? file.name : '拖拽 Word / Markdown 文件到此处，或点击选择'}
                </p>
                <p className="mt-2 text-xs text-[#4E5969]">
                  支持 .docx / .md / .txt · 最大 40MB · Word 公式自动转 LaTeX
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept=".docx,.md,.txt"
                  onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = '' }}
                />
              </div>

              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <label className="flex items-center gap-3 rounded-[8px] border border-[#1D2129]/[0.08] bg-[#F5F7FA] p-4">
                  <input
                    type="checkbox"
                    checked={withAnswers}
                    onChange={(e) => setWithAnswers(e.target.checked)}
                    className="h-4 w-4 accent-[#165DFF]"
                  />
                  <span>
                    <span className="block text-sm font-medium">导出时附带缺失答案</span>
                    <span className="mt-0.5 block text-xs text-[#4E5969]">
                      关闭则练习册留空（推荐）；AI 不会静默编造答案
                    </span>
                  </span>
                </label>
                <div className="rounded-[8px] border border-[#1D2129]/[0.08] bg-[#F5F7FA] p-4 text-xs text-[#4E5969]">
                  <span className="mb-1 block font-medium text-[#4E5969]">处理流程</span>
                  解析结构 → AI 拆知识点/例题/练习 → 原生公式排版 → 人工核对 → 导出 Word
                </div>
              </div>

              <div className="mt-6 flex justify-end">
                <button onClick={handleGenerate} className="btn-brand rounded-[8px] px-6 py-3 text-sm font-semibold">
                  🚀 开始生成
                </button>
              </div>
            </div>
          </section>
        )}

        {/* ══════ 阶段 2：进度 ══════ */}
        {phase === 'processing' && (
          <section className="mx-auto max-w-2xl rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-6 sm:p-8">
            <div className="mb-8 flex flex-col items-center text-center">
              <div className="mb-4 h-16 w-16 animate-spin rounded-full border-4 border-blue-500/30 border-t-blue-400" />
              <h2 className="text-xl font-bold">正在生成教辅书…</h2>
              <p className="mt-2 text-sm text-[#4E5969]">{progressMsg || '请稍候'}</p>
              <p className="mt-1 text-xs text-[#86909C]">任务 ID：{taskId}</p>
            </div>

            {/* 总进度条 */}
            <div className="mb-8">
              <div className="mb-2 flex justify-between text-xs text-[#4E5969]">
                <span>总进度</span><span>{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-500 ease-out"
                  style={{ width: `${Math.max(progress, 3)}%` }}
                />
              </div>
            </div>

            {/* 阶段列表 */}
            <div className="space-y-3">
              {STAGES.slice(0, 3).map((s) => {
                const idx = STAGE_ORDER.indexOf(s.key)
                const cur = STAGE_ORDER.indexOf(stage)
                const reached = cur >= idx
                const active = cur === idx
                return (
                  <div
                    key={s.key}
                    className={`flex items-center gap-3 rounded-[8px] border px-4 py-3 transition ${
                      active
                        ? 'border-blue-500/40 bg-blue-500/10'
                        : reached
                          ? 'border-[#1D2129]/[0.08] bg-[#1D2129]/[0.03]'
                          : 'border-transparent opacity-40'
                    }`}
                  >
                    <span className="text-xl">{reached ? s.icon : '⏳'}</span>
                    <span className={`text-sm ${active ? 'font-medium text-[#0A9FCF]' : reached ? 'text-[#4E5969]' : 'text-[#86909C]'}`}>
                      {s.label}
                    </span>
                    {reached && !active && <span className="ml-auto text-xs text-[#00A870]">✓</span>}
                    {active && <span className="ml-auto h-4 w-4 animate-spin rounded-full border-2 border-blue-400 border-t-transparent" />}
                  </div>
                )
              })}
            </div>

            <p className="mt-8 text-center text-xs text-[#86909C]">
              AI 分析通常需要 30-90 秒，页面会自动更新进度，请勿关闭
            </p>
          </section>
        )}

        {/* ══════ 阶段 3：结果 ══════ */}
        {phase === 'result' && doc && (
          <div className="space-y-6">
            {/* 结果概览栏 */}
            <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <h2 className="truncate text-xl font-bold">{doc.meta?.title || resultTitle}</h2>
                  <p className="mt-1 text-xs text-[#4E5969]">
                    {doc.meta?.grade || '—'} · {doc.meta?.subject || '—'} ·{' '}
                    {doc.chapters?.length || 0} 章 · {countExamples(doc)} 例题 · {doc.exercises?.length || 0} 练习
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {reviewItems.length > 0 && (
                    <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-[#D97706]">
                      ⚠️ {reviewItems.length} 题待核对
                    </span>
                  )}
                </div>
              </div>
            </section>

            <div className="grid gap-6 lg:grid-cols-2">
              {/* ── 左：结构化内容 ── */}
              <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                <div className="mb-4 flex gap-2 border-b border-[#1D2129]/[0.06]">
                  <button
                    onClick={() => setActiveTab('structure')}
                    className={`border-b-2 px-3 py-2 text-sm transition ${activeTab === 'structure' ? 'border-[#165DFF] text-[#165DFF]' : 'border-transparent text-[#4E5969]'}`}
                  >
                    结构预览
                  </button>
                  <button
                    onClick={() => setActiveTab('markdown')}
                    className={`border-b-2 px-3 py-2 text-sm transition ${activeTab === 'markdown' ? 'border-[#165DFF] text-[#165DFF]' : 'border-transparent text-[#4E5969]'}`}
                  >
                    排版预览
                  </button>
                </div>

                {activeTab === 'structure' ? (
                  <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
                    {doc.preface && (
                      <div className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA] p-3">
                        <MarkdownContent content={doc.preface} />
                      </div>
                    )}
                    {(doc.chapters || []).map((ch) => (
                      <ChapterView
                        key={ch.id}
                        chapter={ch}
                        expanded={expandedChapters[ch.id] !== false}
                        onToggle={() => setExpandedChapters((p) => ({ ...p, [ch.id]: p[ch.id] === false }))}
                        savedIds={savedIds}
                      />
                    ))}
                    {doc.exercises?.length > 0 && (
                      <details className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA]">
                        <summary className="cursor-pointer p-3 text-sm font-semibold text-[#00A870]">
                          📝 课后练习（{doc.exercises.length}）
                        </summary>
                        <div className="space-y-3 border-t border-[#1D2129]/[0.06] p-3">
                          {doc.exercises.map((q, i) => (
                            <QuestionView key={q.id} q={q} index={i + 1} saved={savedIds.has(q.id)} />
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                ) : (
                  <div className="max-h-[70vh] overflow-y-auto rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA] p-4">
                    <MarkdownContent content={markdown || '（暂无排版预览）'} />
                  </div>
                )}
              </section>

              {/* ── 右：待核对区 ── */}
              <section className="rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] p-5">
                <div className="mb-1 flex items-center gap-2">
                  <span className="text-lg">🔍</span>
                  <h2 className="text-base font-semibold">待核对区</h2>
                  {reviewItems.length > 0 && (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-[#D97706]">
                      {reviewItems.length}
                    </span>
                  )}
                </div>
                <p className="mb-4 text-xs text-[#4E5969]">
                  AI 严格遵守「不编造答案」原则。以下题目缺答案，请人工补齐后导出。
                </p>

                <div
                  className="max-h-[70vh] space-y-3 overflow-y-auto pr-1"
                  onScroll={(e) => {
                    // 滚动到底部附近时增量加载下一页，输入过程不卡顿
                    const el = e.currentTarget
                    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
                      setReviewVisibleCount((c) => Math.min(c + REVIEW_PAGE_SIZE, reviewItems.length))
                    }
                  }}
                >
                  {reviewItems.length === 0 ? (
                    <div className="rounded-[8px] border border-emerald-500/30 bg-emerald-500/5 px-4 py-8 text-center">
                      <div className="mb-2 text-3xl">✨</div>
                      <p className="text-sm text-[#00A870]">所有题目均有答案</p>
                      <p className="mt-1 text-xs text-[#4E5969]">可以直接导出了</p>
                    </div>
                  ) : (
                    reviewItems.slice(0, reviewVisibleCount).map((item) => (
                      <ReviewCard
                        key={item.id}
                        item={item}
                        answer={answers[item.id] ?? ''}
                        analysis={analyses[item.id] ?? ''}
                        saving={savingId === item.id}
                        deriving={derivingId === item.id}
                        onAnswerChange={(v) => setAnswers((p) => ({ ...p, [item.id]: v }))}
                        onAnalysisChange={(v) => setAnalyses((p) => ({ ...p, [item.id]: v }))}
                        onSave={() => handleSaveAnswer(item)}
                        onDerive={() => handleDerive(item)}
                        onOpenMath={(field) => setMathTarget({
                          id: item.id,
                          field,
                          latex: field === 'answer' ? (answers[item.id] ?? '') : (analyses[item.id] ?? ''),
                        })}
                      />
                    ))
                  )}
                  {reviewItems.length > reviewVisibleCount && (
                    <button
                      onClick={() => setReviewVisibleCount((c) => Math.min(c + REVIEW_PAGE_SIZE, reviewItems.length))}
                      className="w-full rounded-[6px] border border-dashed border-[#165DFF]/40 py-2 text-xs text-[#165DFF] transition hover:bg-blue-500/5"
                    >
                      已显示 {reviewVisibleCount} / {reviewItems.length} 题 · 点击加载更多（或向下滚动）
                    </button>
                  )}
                </div>

                {/* 导出 / 发布按钮 */}
                <div className="mt-5 space-y-3 border-t border-[#1D2129]/[0.06] pt-5">
                  <button
                    onClick={handleExport}
                    disabled={exporting || reviewItems.length > 0}
                    className="btn-brand w-full rounded-[8px] px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                    title={reviewItems.length > 0 ? '请先核对并补齐待确认题目' : '导出 Word'}
                  >
                    {exporting ? '⏳ 正在导出…' : reviewItems.length > 0 ? `⚠️ 请先核对 ${reviewItems.length} 题` : '📥 确认无误，导出 Word'}
                  </button>
                  <p className="text-center text-xs text-[#4E5969]">
                    导出为原生 OMML 公式 Word，可二次编辑
                  </p>

                  {/* 发布为班级讲义 */}
                  <div className="border-t border-[#1D2129]/[0.06] pt-4">
                    <label className="mb-2 block text-xs font-medium text-[#9AA5BC]">
                      分发方式
                    </label>
                    <select
                      value={classId}
                      onChange={(e) => setClassId(e.target.value)}
                      className="mb-2 w-full rounded-[8px] border border-[#E5E6EB] bg-[#FFFFFF] px-3 py-2 text-sm text-[#1D2129] focus:border-blue-500/50 focus:outline-none"
                    >
                      <option value="">公开分享码（学生凭码领取）</option>
                      {classes.map(c => (
                        <option key={c.id} value={c.id}>定向分发到：{c.name}</option>
                      ))}
                    </select>
                    {classes.length === 0 && (
                      <p className="mb-2 text-xs text-[#4E5969]">还没有班级？先在「我的班级」创建，即可一键分发到全班</p>
                    )}
                    <input
                      value={className}
                      onChange={(e) => setClassName(e.target.value)}
                      placeholder="班级名称备注（可选，公开分享时用）"
                      className="mb-3 w-full rounded-[8px] border border-[#E5E6EB] bg-[#1D2129]/[0.04] px-3 py-2 text-sm text-[#1D2129] placeholder:text-[#86909C] focus:border-blue-500/50 focus:outline-none"
                    />
                    <button
                      onClick={handlePublish}
                      disabled={publishing || reviewItems.length > 0}
                      className="w-full rounded-[8px] border border-emerald-500/40 bg-emerald-500/10 px-5 py-3 text-sm font-semibold text-[#00A870] transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                      title={reviewItems.length > 0 ? '请先核对并补齐待确认题目' : '发布讲义'}
                    >
                      {publishing ? '⏳ 正在发布…' : reviewItems.length > 0 ? `⚠️ 请先核对 ${reviewItems.length} 题` : classId ? '📤 发布到班级' : '📤 发布为班级讲义'}
                    </button>
                    <p className="mt-2 text-center text-xs text-[#4E5969]">
                      {classId ? '全班学生自动收到讲义，无需领取；分享码仍可发给非本班学生' : '发布后学生凭分享码在「我的讲义」中领取并在线练习'}
                    </p>
                  </div>

                  {publishNotice && shareInfo && (
                    <div className="rounded-[8px] border border-emerald-500/30 bg-emerald-500/10 p-4">
                      <p className="mb-2 text-xs text-[#00A870]">{publishNotice}</p>
                      <div className="flex items-center gap-2 rounded-[6px] bg-black/30 px-3 py-2">
                        <code className="flex-1 truncate text-sm tracking-wider text-[#1D2129]">{shareInfo.shareCode}</code>
                        <button
                          onClick={() => { void navigator.clipboard?.writeText(shareInfo.shareCode) }}
                          className="rounded-[6px] border border-[#E5E6EB] px-2 py-1 text-xs text-[#B8C2D9] hover:border-white/30"
                        >
                          复制分享码
                        </button>
                      </div>
                      <a
                        href={`${window.location.origin}${shareInfo.sharePath}`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 block truncate text-center text-xs text-[#165DFF] underline hover:text-[#165DFF]"
                      >
                        打开学生领取链接：{shareInfo.sharePath}
                      </a>
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}
      </main>

      {/* 全局公式编辑器：带虚拟键盘的 MathLive，接回待核对区输入框 */}
      <MathLiveDialog
        open={!!mathTarget}
        initialLatex={mathTarget?.field === 'answer'
          ? (answers[mathTarget.id] ?? '')
          : (analyses[mathTarget?.id ?? ''] ?? '')}
        onClose={() => setMathTarget(null)}
        onApply={(latex) => {
          if (!mathTarget) return
          const wrapped = `$${latex}$`
          if (mathTarget.field === 'answer') {
            setAnswers((p) => ({ ...p, [mathTarget.id]: p[mathTarget.id] ? `${p[mathTarget.id]} ${wrapped}` : wrapped }))
          } else {
            setAnalyses((p) => ({ ...p, [mathTarget.id]: p[mathTarget.id] ? `${p[mathTarget.id]} ${wrapped}` : wrapped }))
          }
          setMathTarget(null)
        }}
      />
    </div>
  )
}

// ───────────── 子组件 ─────────────

function ChapterView({ chapter, expanded, onToggle, savedIds }: {
  chapter: TextbookChapter
  expanded: boolean
  onToggle: () => void
  savedIds: Set<string>
}) {
  let exampleCount = 0
  for (const s of chapter.sections || []) for (const t of s.topics || []) for (const b of t.blocks || []) if (b.type === 'example') exampleCount++

  return (
    <details className="rounded-[8px] border border-[#1D2129]/[0.06] bg-[#F5F7FA]" open={expanded}>
      <summary onClick={(e) => { e.preventDefault(); onToggle() }} className="cursor-pointer p-3 text-sm font-semibold text-[#1D2129]">
        📖 {chapter.title} <span className="ml-2 text-xs font-normal text-[#4E5969]">{chapter.sections?.length || 0} 节 · {exampleCount} 例题</span>
      </summary>
      <div className="space-y-3 border-t border-[#1D2129]/[0.06] p-3">
        {(chapter.sections || []).map((sec) => (
          <div key={sec.id} className="space-y-2">
            <h4 className="text-sm font-medium text-[#00A870]/90">📌 {sec.title}</h4>
            {(sec.topics || []).map((tp) => (
              <div key={tp.id} className="rounded-[6px] border border-[#1D2129]/[0.05] bg-[#FFFFFF] p-3">
                {tp.title && <h5 className="mb-2 text-xs font-semibold text-[#0A9FCF]/90">{tp.title}</h5>}
                {(tp.blocks || []).map((b) => {
                  if (b.type === 'example' && b.question) {
                    return <QuestionView key={b.id} q={b.question} saved={savedIds.has(b.question.id)} label="例题" />
                  }
                  return (
                    <div key={b.id} className="mb-2 text-sm text-[#4E5969]">
                      <MarkdownContent content={b.markdown || ''} />
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  )
}

function QuestionView({ q, index, saved, label }: {
  q: TextbookQuestion
  index?: number
  saved?: boolean
  label?: string
}) {
  return (
    <div className="rounded-[6px] border border-[#1D2129]/[0.05] bg-[#FFFFFF] p-3 text-sm">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[11px] text-[#165DFF]">
          {label || (index ? `第${index}题` : '题目')}
        </span>
        {q.qtype && <span className="text-[11px] text-[#4E5969]">{qtypeLabel(q.qtype)}</span>}
        {q.difficulty && <span className="text-[11px] text-[#D97706]/70">{'★'.repeat(q.difficulty)}</span>}
        {saved && <span className="ml-auto text-[11px] text-[#00A870]">✓ 已核对</span>}
        {(q.missingAnswer || q.needsReview) && !saved && (
          <span className="ml-auto rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-[#D97706]">⚠ 待核对</span>
        )}
      </div>
      <div className="text-[#1D2129]"><MathRenderer text={q.stem} className="text-sm" /></div>
      {q.options?.length ? (
        <div className="mt-2 space-y-1">
          {q.options.map((o) => (
            <div key={o.key} className="text-[#4E5969]">
              <span className="mr-2 text-[#165DFF]">{o.key}.</span>
              <MathRenderer text={o.text} className="inline text-sm" />
            </div>
          ))}
        </div>
      ) : null}
      {q.answer && (
        <div className="mt-2 border-t border-[#1D2129]/[0.05] pt-2 text-xs">
          <span className="text-[#00A870]">答案：</span>
          <MathRenderer text={q.answer} className="inline text-xs" />
        </div>
      )}
      {q.analysis && (
        <div className="mt-1 text-xs text-[#4E5969]">
          <MarkdownContent content={q.analysis} />
        </div>
      )}
    </div>
  )
}

function ReviewCard({ item, answer, analysis, saving, deriving, onAnswerChange, onAnalysisChange, onSave, onDerive, onOpenMath }: {
  item: ReviewItem
  answer: string
  analysis: string
  saving: boolean
  deriving: boolean
  onAnswerChange: (v: string) => void
  onAnalysisChange: (v: string) => void
  onSave: () => void
  onDerive: () => void
  onOpenMath: (field: 'answer' | 'analysis') => void
}) {
  return (
    <div className="relative overflow-hidden rounded-[8px] border border-amber-500/30 bg-amber-500/[0.04] p-4">
      {/* 黄色警告角标 */}
      <div className="absolute right-0 top-0 rounded-bl-lg bg-amber-500/80 px-2 py-0.5 text-[11px] font-medium text-[#1D2129]">
        ⚠ 待核对
      </div>
      <p className="mb-1 pr-14 text-[11px] text-[#D97706]/80">{item.reason} · {item.location}</p>
      <div className="mb-3 text-sm text-[#1D2129]">
        <MathRenderer text={item.stem} className="text-sm" />
      </div>
      <div className="mb-2 flex items-stretch gap-2">
        <input
          type="text"
          value={answer}
          onChange={(e) => onAnswerChange(e.target.value)}
          placeholder="输入标准答案（可点右侧 √x 插入公式）"
          className="min-w-0 flex-1 rounded-[6px] border border-[#E5E6EB] bg-[#F5F7FA] px-3 py-2 text-sm text-[#1D2129] placeholder-[#4E5969] outline-none focus:border-amber-400"
        />
        <button
          type="button"
          onClick={() => onOpenMath('answer')}
          title="打开公式编辑器（带虚拟键盘）"
          className="shrink-0 rounded-[6px] border border-blue-500/40 bg-blue-500/5 px-2.5 text-sm font-medium text-[#165DFF] transition hover:bg-blue-500/15"
        >
          √x
        </button>
      </div>
      <div className="mb-3 flex items-stretch gap-2">
        <textarea
          value={analysis}
          onChange={(e) => onAnalysisChange(e.target.value)}
          placeholder="解析（可选，支持 Markdown；点右侧 √x 插入公式）"
          rows={2}
          className="min-w-0 flex-1 resize-y rounded-[6px] border border-[#E5E6EB] bg-[#F5F7FA] px-3 py-2 text-sm text-[#1D2129] placeholder-[#4E5969] outline-none focus:border-amber-400"
        />
        <button
          type="button"
          onClick={() => onOpenMath('analysis')}
          title="打开公式编辑器（带虚拟键盘）"
          className="shrink-0 self-start rounded-[6px] border border-blue-500/40 bg-blue-500/5 px-2.5 py-2 text-sm font-medium text-[#165DFF] transition hover:bg-blue-500/15"
        >
          √x
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          onClick={onSave}
          disabled={saving || !answer.trim()}
          className="rounded-[6px] bg-amber-500/90 px-3 py-1.5 text-xs font-medium text-[#1D2129] transition hover:bg-amber-400 disabled:opacity-40"
        >
          {saving ? '保存中…' : '✓ 保存答案'}
        </button>
        <button
          onClick={onDerive}
          disabled={deriving}
          className="rounded-[6px] border border-blue-500/40 px-3 py-1.5 text-xs text-[#165DFF] transition hover:bg-blue-500/10 disabled:opacity-40"
        >
          {deriving ? '推导中…' : '🤖 让 AI 帮我推导'}
        </button>
      </div>
    </div>
  )
}

// ───────────── 工具 ─────────────

function qtypeLabel(t: string) {
  return { single: '单选题', multiple: '多选题', blank: '填空题', solution: '解答题' }[t] || '题目'
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** 从 TextbookDoc 收集待核对题目（status 恢复兜底） */
function collectReview(doc: TextbookDoc): ReviewItem[] {
  const items: ReviewItem[] = []
  const push = (q: TextbookQuestion, source: string, location: string) => {
    if (!q) return
    if (q.missingAnswer || !String(q.answer || '').trim() || q.needsReview) {
      items.push({
        id: q.id || '', stem: String(q.stem || '').slice(0, 200), answer: q.answer || '',
        qtype: q.qtype || '', source, location,
        reason: q.missingAnswer ? '原文缺失答案' : '答案需复核',
      })
    }
  }
  for (const ch of doc.chapters || []) {
    for (const sec of ch.sections || []) {
      for (const tp of sec.topics || []) {
        const loc = `${ch.title} / ${sec.title}${tp.title ? ' / ' + tp.title : ''}`
        for (const b of tp.blocks || []) if (b.type === 'example') push(b.question as TextbookQuestion, 'example', loc)
      }
    }
  }
  for (const ex of doc.exercises || []) push(ex, 'exercise', '课后练习')
  return items
}

function countExamples(doc: TextbookDoc) {
  let n = 0
  for (const ch of doc.chapters || []) for (const s of ch.sections || []) for (const t of s.topics || []) for (const b of t.blocks || []) if (b.type === 'example') n++
  return n
}
