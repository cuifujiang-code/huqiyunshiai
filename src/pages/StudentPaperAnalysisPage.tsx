import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import DashboardHeader from '../components/layout/DashboardHeader'
import { useAuth } from '../context/AuthContext'
import { useWallet } from '../context/WalletContext'
import { postApiJson } from '../lib/postApiJson'
import {
  submitPaperAnalysis,
  pollPaperAnalysisStatus,
  pollBrainReview,
  type AnalysisStage,
  type AnalysisTaskStatus,
} from '../lib/paperAnalysisAsyncApi'
import { exportAnalysisReport, checkReportExportHealth } from '../lib/paperAnalysisExportApi'
import MarkdownContent from '../components/common/MarkdownContent'

/* ---------------------------------------------------------------- 类型 */

interface PaperFile {
  fileName: string
  base64: string
  mimeType: string
  size: number
}

interface PaperInput {
  examName: string
  examDate: string
  examFile?: PaperFile
  answerSheet?: PaperFile
  /** 答题卷照片（多张）—— 解答题走 AI 视觉批改 */
  answerSheetImages?: PaperFile[]
  answerFile?: PaperFile
}

interface AnalysisRow {
  no: number
  qtype: string
  fullScore: number
  score: number
  correct: boolean
  lostScore: number
  knowledgePoint: string
  topic: string
  difficulty: string
  examineDirection: string
  studentAnswer: string
  standardAnswer: string
  errorType: string | null
  errorTypeName: string | null
  lossNature: string
  deepReason: string
  steps: { step1?: string; step2?: string; step3?: string; breakPoint?: string; missing?: string } | null
  needConfirm: boolean
  confirmReason: string
  answerSource: string
  /** 判定来源：vision = AI 视觉批改，text = 文本 AI 批改 */
  scoredBy?: 'vision' | 'text'
  /** 视觉批改：踩到的得分点 */
  correctParts?: string[]
  /** 视觉批改：缺失的得分点 */
  missingParts?: string[]
  /** 视觉批改：给学生的评语 */
  comment?: string
  /** 教材标准知识点（归一化后） */
  knowledgePointStandard?: string
  /** 教材标准考点 */
  examPointStandard?: string
  /** 所属高考专题 */
  gkTopicName?: string
  /** 该知识点的高考单卷平均分值 */
  gaokaoScoreWeight?: number | null
  /** 该知识点占高考 150 分的比例 */
  gaokaoPct?: number | null
}

interface PaperSummary {
  totalScore: number
  fullScore: number
  rate: number
  wrongCount: number
  needConfirmCount: number
  errorRank: { code: string; name: string; lossNature: string; advice: string; lostScore: number; count: number; questions: number[]; papers?: string[] }[]
  kpRank: { knowledgePoint: string; topic: string; lostScore: number; count: number; questions: number[]; papers?: string[] }[]
  difficultyRank: { level: string; lostScore: number; count: number; questions: number[] }[]
}

interface PaperResult {
  examName: string
  examDate: string
  subject: string
  error?: string | null
  /** AI 服务降级提示（如 DeepSeek 欠费，已自动改用豆包） */
  aiNotice?: string | null
  rows: AnalysisRow[]
  summary: PaperSummary | null
  tables: { full: string; wrong: string; summary: string }
  unresolvedQuestions?: number[]
  /** Step 1：单卷深度诊断全文（Markdown，教研级颗粒度） */
  deepReport?: string
  deepProvider?: string
  /** AI 不可用时用了结构化数据兜底 */
  deepFallback?: boolean
  deepError?: string
  deepMissing?: string[]
  /** 数据权威校验失败：AI 正文与结构化分数冲突 */
  deepValidationFailed?: boolean
  /** 数据存在异常，需显示红标提示核对原始试卷 */
  dataConflict?: boolean
  /** 主脑视觉复核队列：低置信题异步交主脑逐图认读 */
  brainReview?: {
    reviewId: string
    state: 'pending' | 'reviewing' | 'done'
    pendingCount: number
    qnos: number[]
    hint?: string
  }
}

interface MergedResult {
  paperCount: number
  totalScore: number
  fullScore: number
  rate: number
  papers: { examName: string; examDate: string; subject: string; totalScore?: number; fullScore?: number; rate?: number; wrongCount?: number }[]
  errorRank: PaperSummary['errorRank']
  kpRank: PaperSummary['kpRank']
  commonWeakPoints: PaperSummary['kpRank']
  commonErrorPatterns: PaperSummary['errorRank']
  diagnosis: string[]
  /** Step 2：多卷对比分析全文（Markdown） */
  crossReport?: string
  crossError?: string
  crossMissing?: string[]
}

/* ---------------------------------------------------------------- 工具 */

const MAX_FILE_MB = 12

function fileToPayload(file: File): Promise<PaperFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const base64 = result.includes(',') ? result.split(',')[1] : result
      resolve({
        fileName: file.name,
        base64,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
      })
    }
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

function renderMarkdown(text: string) {
  if (!text) return null
  const lines = String(text).split('\n')
  const out: React.ReactNode[] = []
  let list: string[] = []
  const flushList = (key: string) => {
    if (!list.length) return
    out.push(
      <ul key={key} className="my-2 list-disc space-y-1 pl-5 text-sm text-[#4E5969]">
        {list.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>,
    )
    list = []
  }
  lines.forEach((raw, i) => {
    const line = raw.trimEnd()
    if (/^\|/.test(line)) {
      // 表格
      flushList(`l${i}`)
      out.push(<MarkdownTable key={`t${i}`} raw={line} />)
      return
    }
    if (/^[-*]\s+/.test(line)) {
      list.push(line.replace(/^[-*]\s+/, ''))
      return
    }
    if (/^#{1,6}\s+/.test(line)) {
      flushList(`l${i}`)
      const level = line.match(/^#+/)![0].length
      const text2 = line.replace(/^#+\s+/, '')
      out.push(
        <p
          key={`h${i}`}
          className={`mt-3 mb-1 font-semibold ${level <= 2 ? 'text-base text-[#00A870]' : 'text-sm text-[#00A870]/90'}`}
        >
          {text2}
        </p>,
      )
      return
    }
    if (!line.trim()) {
      flushList(`l${i}`)
      return
    }
    flushList(`l${i}`)
    out.push(
      <p key={`p${i}`} className="my-1.5 text-sm leading-relaxed text-[#4E5969]">
        <InlineBold text={line} />
      </p>,
    )
  })
  flushList('last')
  return out
}

function InlineBold({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g)
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <strong key={i} className="font-semibold text-[#1D2129]">
            {p}
          </strong>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  )
}

function MarkdownTable({ raw }: { raw: string }) {
  const rows = raw.split('\n').filter((r) => r.trim())
  if (!rows.length) return null
  const cellsOf = (r: string) =>
    r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
  const head = cellsOf(rows[0])
  const body = rows.slice(1).filter((r) => !/^[\s|:-]+$/.test(r)).map(cellsOf)
  return (
    <div className="my-2 overflow-x-auto rounded-lg border border-[#E5E6EB]">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="bg-white/80">
            {head.map((h, i) => (
              <th key={i} className="border-b border-[#E5E6EB] px-2 py-1.5 text-left font-medium text-[#4E5969]">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri} className={ri % 2 ? 'bg-white/40' : ''}>
              {r.map((c, ci) => (
                <td key={ci} className="border-b border-[#E5E6EB]/60 px-2 py-1.5 align-top text-[#4E5969]">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------------------------------------------------------------- 组件 */

export default function StudentPaperAnalysisPage() {
  const { profile } = useAuth()
  const { guard } = useWallet()
  // 开发调试入口：未登录时也能直接用。
  // 用 import.meta.env.DEV 限定，生产构建时这段会被完全剔除，不留绕过鉴权的路径。
  const effectiveUserId = profile?.id || (import.meta.env.DEV ? 'dev-local-student' : '')
  const [papers, setPapers] = useState<PaperInput[]>([
    { examName: '', examDate: '', },
  ])
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // 异步分析进度（提交→轮询）：status/stage/progress 驱动进度条
  const [taskProgress, setTaskProgress] = useState<{
    status: AnalysisTaskStatus
    stage: AnalysisStage
    progress: number
    message: string
  } | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 组件卸载时清理轮询，避免内存泄漏 / setState on unmounted
  useEffect(() => () => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current)
  }, [])
  const [result, setResult] = useState<{
    papers: PaperResult[]
    merged: MergedResult | null
    /** Step 2：多卷对比分析全文 */
    crossReport?: string
    crossError?: string
    crossMissing?: string[]
  } | null>(null)
  const fileRefs = useRef<Map<string, File>>(new Map())

  // ── 结果持久化 ────────────────────────────────────────────────
  // ⚠️ 之前结果只存在 React state 里：点「返回上传」或刷新页面就丢，
  //    用户再也找不到下载入口。现在落 localStorage，随时可重新下载。
  const STORAGE_KEY = 'paper-analysis:last-result'
  const [savedResult, setSavedResult] = useState<typeof result | null>(null)

  /** 页面加载时恢复上次结果 */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const saved = JSON.parse(raw)
      if (saved?.papers?.length) {
        setSavedResult(saved)
        setResult(saved)
      }
    } catch (e) {
      console.warn('[paperAnalysis] 恢复上次结果失败', e)
    }
  }, [])

  /** 分析成功后保存（含持久化） */
  const persistResult = useCallback((r: typeof result) => {
    setResult(r)
    setSavedResult(r)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(r))
    } catch (e) {
      // 结果过大超出 localStorage 配额时静默降级（仍可当次下载）
      console.warn('[paperAnalysis] 结果缓存失败（可能超出配额）', e)
    }
  }, [])

  /**
   * ★ 主脑视觉复核轮询：结果里出现 brainReview=pending 时，
   *   每 8 秒查一次队列状态；完成后拉回修正 rows，合并进 papers 与 summaries，
   *   并把状态条切换到「已复核」。
   */
  const brainPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [brainReviewing, setBrainReviewing] = useState<Record<string, { done: number; total: number }>>({})
  useEffect(() => {
    if (brainPollRef.current) {
      clearInterval(brainPollRef.current)
      brainPollRef.current = null
    }
    const pending = (result?.papers || []).filter(
      (p: any) => p?.brainReview?.reviewId && (p.brainReview.state === 'pending' || p.brainReview.state === 'reviewing'),
    )
    if (!pending.length) return

    let doneIds = new Set<string>()
    const tick = async () => {
      for (const p of pending) {
        const rid = p.brainReview!.reviewId
        if (doneIds.has(rid)) continue
        const st = await pollBrainReview(rid)
        if (!st || st.status === 'none') continue
        const isDone = st.status === 'done'
        const fixes = (st.rows || []).filter((r) => r.brainReview)
        // 逐题精修：只要有已完成题的权威结论，就实时合并进 rows + 重算分数（不等全部 done）
        if (fixes.length) {
          setResult((prev: any) => {
            if (!prev?.papers) return prev
            const papers = prev.papers.map((pp: any) => {
              if (pp?.brainReview?.reviewId !== rid) return pp
              const fixByQno = new Map(fixes.map((r) => [String(r.qno ?? r.no), r]))
              const rows = (pp.rows || []).map((row: any) => {
                const fix = fixByQno.get(String(row.qno ?? row.no))
                return fix ? { ...row, ...fix } : row
              })
              const totalScore = rows.reduce((s: number, r: any) => s + (r.correct ? Number(r.score || 0) : 0), 0)
              const summary = pp.summary
                ? { ...pp.summary, totalScore, needConfirmCount: rows.filter((r: any) => r.needConfirm).length }
                : pp.summary
              return {
                ...pp,
                rows,
                summary,
                brainReview: isDone
                  ? { ...pp.brainReview, state: 'done', pendingCount: 0 }
                  : { ...pp.brainReview, state: 'reviewing', pendingCount: st.total - st.done },
              }
            })
            const merged = { ...(prev.merged || {}), papers } as any
            const next = { ...prev, papers, merged }
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
            return next
          })
        }
        if (isDone) {
          doneIds.add(rid)
          setBrainReviewing((prev) => {
            const next = { ...prev }
            delete next[rid]
            return next
          })
          setSavedResult((prev: any) => {
            if (!prev?.papers) return prev
            const papers = prev.papers.map((pp: any) =>
              pp?.brainReview?.reviewId === rid
                ? { ...pp, brainReview: { ...pp.brainReview, state: 'done', pendingCount: 0 } }
                : pp,
            )
            return { ...prev, papers }
          })
        } else {
          setBrainReviewing((prev) => ({ ...prev, [rid]: { done: st.done || 0, total: st.total || 0 } }))
        }
      }
    }
    void tick()
    brainPollRef.current = setInterval(tick, 8000)
    return () => {
      if (brainPollRef.current) clearInterval(brainPollRef.current)
      brainPollRef.current = null
    }
  }, [result])

  /** 下载上次报告（不依赖当前页面状态） */
  const handleDownloadSaved = useCallback(async () => {
    const src = result || savedResult
    if (!src) return
    setExporting(true)
    setExportMsg(null)
    try {
      const rawName = src.papers?.[0]?.examName || '试卷'
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_')
      const r = await exportAnalysisReport(src, `${safeName}-学习诊断报告.docx`)
      setExportMsg(r.ok ? '✅ 报告已生成，浏览器开始下载' : `❌ 导出失败：${r.message || '未知错误'}`)
    } finally {
      setExporting(false)
    }
  }, [result, savedResult])

  // ── 导出报告（Word）────────────────────────────────────────────
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  /** 导出服务是否可用（null = 未知，不阻塞用户） */
  const [exportReady, setExportReady] = useState<boolean | null>(null)

  /** 导出服务是否可用（不可用时按钮给出明确提示，而不是点了没反应） */
  async function handleExportReport() {
    if (!result || exporting) return
    setExporting(true)
    setExportMsg(null)
    try {
      const rawName = result.papers?.[0]?.examName || '试卷'
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_')
      const filename = `${safeName}-学习诊断报告.docx`
      const r = await exportAnalysisReport(result, filename)
      if (r.ok) {
        setExportMsg('✅ 报告已生成，浏览器开始下载')
      } else {
        setExportMsg(`❌ 导出失败：${r.message || '未知错误'}`)
      }
    } finally {
      setExporting(false)
    }
  }

  // 导出服务探活：结果出来时查一次，不可用就提前告诉用户
  useEffect(() => {
    if (!result) return
    let alive = true
    checkReportExportHealth().then((r) => {
      if (alive) setExportReady(r.available)
    })
    return () => { alive = false }
  }, [result])

  const updatePaper = (idx: number, patch: Partial<PaperInput>) => {
    setPapers((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)))
  }

  const onPick = useCallback(
    async (idx: number, key: 'examFile' | 'answerSheet' | 'answerFile', file?: File) => {
      if (!file) {
        updatePaper(idx, { [key]: undefined } as Partial<PaperInput>)
        fileRefs.current.delete(`${idx}:${key}`)
        return
      }
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        setMessage(`文件过大（${(file.size / 1024 / 1024).toFixed(1)}MB），请压缩到 ${MAX_FILE_MB}MB 以内`)
        return
      }
      try {
        const payload = await fileToPayload(file)
        updatePaper(idx, { [key]: payload } as Partial<PaperInput>)
        fileRefs.current.set(`${idx}:${key}`, file)
        setMessage(null)
      } catch (err) {
        setMessage(err instanceof Error ? err.message : '文件读取失败')
      }
    },
    [],
  )

  const addPaper = () => {
    setPapers((prev) => [...prev, { examName: '', examDate: '' }])
  }
  const removePaper = (idx: number) => {
    setPapers((prev) => prev.filter((_, i) => i !== idx))
  }

  /** 批量添加答题卷照片（解答题走 AI 视觉批改） */
  const onPickImages = useCallback(async (idx: number, files?: FileList | null) => {
    if (!files || !files.length) {
      updatePaper(idx, { answerSheetImages: undefined })
      return
    }
    const list = Array.from(files)
    const tooBig = list.find((f) => f.size > MAX_FILE_MB * 1024 * 1024)
    if (tooBig) {
      setMessage(`图片过大（${tooBig.name}），请压缩到 ${MAX_FILE_MB}MB 以内`)
      return
    }
    try {
      const payloads = await Promise.all(list.map((f) => fileToPayload(f)))
      updatePaper(idx, { answerSheetImages: payloads })
      setMessage(null)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '图片读取失败')
    }
  }, [])

  /** 停止轮询 */
  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  /** 同步兜底：后端尚未部署异步路由时，退回原一次性等待接口（不白屏） */
  const submitSyncFallback = useCallback(async (payload: Record<string, unknown>) => {
    const res = await postApiJson<{ success: boolean; message?: string; result?: any }>(
      '/api/student/paper-analysis',
      payload,
      'paper-analysis',
      { timeoutMs: 600_000 },
    )
    if (res.kind === 'fallback') throw new Error(res.reason)
    if (!res.data?.success) throw new Error(res.data?.message || '分析失败')
    persistResult(res.data.result)
  }, [persistResult])

  const submit = async () => {
    const valid = papers.filter((p) => p.examFile || p.examName)
    if (!valid.length) {
      setMessage('请至少上传一份试卷')
      return
    }
    // 商业闭环：高算力动作前服务端预检，余额不足直接拦截（请求不会发往分析后端）
    if (!(await guard('paper_deep_analysis'))) return
    setLoading(true)
    setMessage(null)
    setTaskProgress(null)
    stopPolling()

    const payloadPapers = valid.map((p, i) => ({
      examName: p.examName || `试卷${i + 1}`,
      examDate: p.examDate,
      subject: '数学',
      examFile: p.examFile,
      answerSheet: p.answerSheet,
      answerSheetImages: p.answerSheetImages,
      answerFile: p.answerFile,
    }))
    const payload = { userId: effectiveUserId, subject: '数学', grade: '高三', papers: payloadPapers }

    // 1) 优先异步提交
    const submitted = await submitPaperAnalysis(payload).catch(() => null)
    if (!submitted || !submitted.ok) {
      // 异步接口不可用（旧后端）→ 同步兜底
      try {
        setTaskProgress({ status: 'processing', stage: 'grading', progress: 20, message: '服务器正在分析中（兼容模式）…' })
        await submitSyncFallback(payload)
        setTaskProgress(null)
      } catch (err) {
        setMessage(err instanceof Error ? err.message : '分析失败')
        setTaskProgress(null)
      } finally {
        setLoading(false)
      }
      return
    }

    // 2) 提交成功 → 立即显示排队状态，开始轮询
    const { taskId, pollIntervalMs } = submitted
    setTaskProgress({ status: 'pending', stage: 'queued', progress: 0, message: '任务已提交，正在排队…' })

    const tick = async () => {
      const polled = await pollPaperAnalysisStatus(taskId).catch(() => null)
      if (!polled) return // 单次网络抖动：跳过本次，下个周期重试
      if (!polled.ok) {
        // 404=任务过期/进程重启 → 停止并提示；其他错误继续重试
        if (polled.expired) {
          stopPolling()
          setTaskProgress(null)
          setMessage(polled.message || '任务已过期，请重新提交')
          setLoading(false)
        }
        return
      }
      const s = polled.status
      setTaskProgress({
        status: s.status,
        stage: s.stage,
        progress: s.progress,
        message: s.message,
      })
      if (s.status === 'success') {
        stopPolling()
        persistResult(s.result as any)
        setTaskProgress(null)
        setLoading(false)
      } else if (s.status === 'failed') {
        stopPolling()
        setTaskProgress(null)
        setMessage(s.error || s.message || '分析失败')
        setLoading(false)
      }
    }

    pollTimerRef.current = setInterval(tick, pollIntervalMs)
    void tick() // 立即查一次，不用等第一个周期
  }

  const totalRate = useMemo(() => {
    if (!result?.merged) return null
    return Math.round(result.merged.rate * 100)
  }, [result])

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <div className="no-print">
        <DashboardHeader
          title="试卷批改分析"
          backTo="/student/dashboard"
          backLabel="返回学习中心"
          featureNavRole="student"
        />
      </div>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {!result && savedResult && (
          <div className="mb-6 rounded-xl border border-emerald-800/60 bg-emerald-950/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[#00A870]">上次分析结果</p>
                <p className="mt-1 truncate text-xs text-[#4E5969]">
                  {savedResult.papers.map((pp) => pp.examName).filter(Boolean).join('　·　')}
                  {savedResult.merged
                    ? `　·　得分率 ${Math.round(savedResult.merged.rate * 100)}%`
                    : ''}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => setResult(savedResult)}
                  className="rounded-lg border border-[#E5E6EB] bg-white/60 px-3 py-1.5 text-xs text-[#1D2129] hover:bg-[#F2F3F5]/60"
                >
                  查看结果
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSaved}
                  disabled={exporting}
                  className="flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs text-[#165DFF] hover:bg-blue-500/20 disabled:opacity-50"
                >
                  {exporting ? '生成中…' : '下载报告（Word）'}
                </button>
              </div>
            </div>
            {exportMsg && (
              <p className="mt-3 rounded-lg border border-[#E5E6EB]/60 bg-white/40 px-3 py-2 text-xs text-[#4E5969]">
                {exportMsg}
              </p>
            )}
          </div>
        )}

        {!result && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-[#1D2129]">上传试卷开始分析</h2>
              <p className="mt-1 text-sm text-[#4E5969]">
                上传<strong className="text-[#4E5969]">试卷原卷</strong>与
                <strong className="text-[#4E5969]">答题卷</strong>（可另传答案文件）。
                没有答案时，系统会自动从试卷库或题库中调取同一道题的答案。
                支持一次上传多份试卷，分别批改后统一汇总。
              </p>
            </div>

            {papers.map((p, idx) => (
              <div key={idx} className="rounded-xl border border-[#E5E6EB] bg-white/40 p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="font-semibold text-[#00A870]">第 {idx + 1} 份试卷</h3>
                  {papers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removePaper(idx)}
                      className="text-xs text-[#86909C] hover:text-[#F53F3F]"
                    >
                      移除
                    </button>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm"
                    placeholder="考试名称（如：高三上期中）"
                    value={p.examName}
                    onChange={(e) => updatePaper(idx, { examName: e.target.value })}
                  />
                  <input
                    type="date"
                    className="rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm"
                    value={p.examDate}
                    onChange={(e) => updatePaper(idx, { examDate: e.target.value })}
                  />
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  {(
                    [
                      ['examFile', '试卷原卷', 'docx / pdf / 图片'],
                      ['answerSheet', '答题卷', '图片 / docx / pdf（扫描版 PDF 会自动转图）'],
                      ['answerFile', '标准答案', '可选，无则自动调取'],
                    ] as const
                  ).map(([key, label, hint]) => (
                    <label
                      key={key}
                      className="flex cursor-pointer flex-col rounded-lg border border-dashed border-[#E5E6EB] px-3 py-3 hover:border-emerald-600/60"
                    >
                      <span className="text-xs font-medium text-[#4E5969]">{label}</span>
                      <span className="mt-0.5 text-[11px] text-[#86909C]">{hint}</span>
                      <input
                        type="file"
                        accept={key === 'answerFile' ? '.docx,.pdf,.txt' : '.docx,.pdf,.txt,.png,.jpg,.jpeg,.webp'}
                        className="hidden"
                        onChange={(e) => onPick(idx, key, e.target.files?.[0])}
                      />
                      <span className="mt-1.5 truncate text-xs text-[#00A870]">
                        {p[key]?.fileName || '点击选择文件'}
                      </span>
                    </label>
                  ))}
                </div>

                {/* 答题卷照片：解答题走 AI 视觉批改 */}
                <div className="mt-3 rounded-lg border border-dashed border-emerald-800/60 bg-emerald-950/10 px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-medium text-[#00A870]">
                        答题卷照片（推荐）
                      </span>
                      <p className="mt-0.5 text-[11px] text-[#86909C]">
                        解答题由 AI 直接看手写原图批改（判分 + 错因 + 三步分析），
                        可多张；客观题同时用 OCR 抽选项自动判分
                      </p>
                    </div>
                    <label className="cursor-pointer rounded-md border border-emerald-700/70 px-3 py-1.5 text-xs text-[#00A870] hover:bg-emerald-900/30">
                      选择照片（可多选）
                      <input
                        type="file"
                        accept=".png,.jpg,.jpeg,.webp"
                        multiple
                        className="hidden"
                        onChange={(e) => onPickImages(idx, e.target.files)}
                      />
                    </label>
                  </div>
                  {p.answerSheetImages?.length ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {p.answerSheetImages.map((img, i) => (
                        <span
                          key={i}
                          className="rounded bg-white/80 px-2 py-1 text-[11px] text-[#4E5969]"
                        >
                          第{i + 1}张 · {img.fileName}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-[#4E5969]">尚未选择照片</p>
                  )}
                </div>
              </div>
            ))}

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={addPaper}
                className="rounded-lg border border-[#E5E6EB] px-4 py-2 text-sm text-[#4E5969] hover:border-[#E5E6EB]"
              >
                + 再加一份试卷
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={loading}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {loading ? '批改分析中…' : '开始批改分析'}
              </button>
            </div>

            {/* 异步进度条：OCR 识别 → AI 逐题分析 → 生成报告 */}
            {loading && taskProgress && (
              <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4">
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="font-medium text-[#165DFF]">{taskProgress.message}</span>
                  <span className="tabular-nums font-semibold text-[#165DFF]">{taskProgress.progress}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-white">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-500 ease-out"
                    style={{ width: `${Math.max(taskProgress.progress, 3)}%` }}
                  />
                </div>
                <div className="mt-3 flex justify-between text-xs">
                  {([
                    ['ocr', '① OCR 识别'],
                    ['grading', '② AI 逐题分析'],
                    ['report', '③ 生成报告'],
                  ] as const).map(([stage, label]) => {
                    const order: AnalysisStage[] = ['queued', 'ocr', 'grading', 'report', 'done']
                    const reached = order.indexOf(taskProgress.stage) >= order.indexOf(stage)
                    return (
                      <span
                        key={stage}
                        className={reached ? 'font-semibold text-[#0A9FCF]' : 'text-[#86909C]'}
                      >
                        {reached ? '✓ ' : ''}{label}
                      </span>
                    )
                  })}
                </div>
                <p className="mt-2 text-xs text-[#86909C]">
                  分析在后台进行，可稍候查看；本页会自动更新进度，请勿重复提交。
                </p>
              </div>
            )}

            {message && (
              <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-4 py-2 text-sm text-[#D97706]">
                {message}
              </p>
            )}
          </div>
        )}

        {result && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold text-[#1D2129]">分析结果</h2>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleExportReport}
                  disabled={exporting || exportReady === false}
                  title={exportReady === false ? '报告导出服务未启动，请联系管理员' : '导出为 Word（公式可编辑、表格已美化）'}
                  className="flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs text-[#165DFF] transition hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {exporting ? (
                    <>
                      <span className="inline-block h-3 w-3 animate-spin rounded-full border border-blue-300 border-t-transparent" />
                      正在生成报告…
                    </>
                  ) : (
                    '下载报告（Word）'
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="text-xs text-[#86909C] hover:text-[#4E5969]"
                >
                  返回上传
                </button>
              </div>
            </div>

            {exportMsg && (
              <p className="rounded-lg border border-[#E5E6EB]/60 bg-white/40 px-3 py-2 text-xs text-[#4E5969]">
                {exportMsg}
              </p>
            )}

            {/* 多卷统一汇总 */}
            {result.merged && result.papers.length > 1 && (
              <section className="rounded-xl border border-emerald-800/60 bg-emerald-950/20 p-5">
                <h3 className="mb-3 text-lg font-semibold text-[#00A870]">
                  多卷统一汇总（{result.merged.paperCount} 份）
                </h3>

                <div className="mb-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-lg bg-white/60 p-3">
                    <p className="text-xs text-[#4E5969]">合计得分</p>
                    <p className="mt-1 text-2xl font-medium">
                      {result.merged.totalScore}
                      <span className="ml-1 text-sm text-[#86909C]">/ {result.merged.fullScore}</span>
                    </p>
                  </div>
                  <div className="rounded-lg bg-white/60 p-3">
                    <p className="text-xs text-[#4E5969]">总得分率</p>
                    <p className="mt-1 text-2xl font-medium">{totalRate}%</p>
                  </div>
                  <div className="rounded-lg bg-white/60 p-3">
                    <p className="text-xs text-[#4E5969]">共性薄弱点</p>
                    <p className="mt-1 text-2xl font-medium">
                      {result.merged.commonWeakPoints.length}
                      <span className="ml-1 text-sm text-[#86909C]">个</span>
                    </p>
                  </div>
                </div>

                {result.merged.diagnosis?.length > 0 && (
                  <div className="mb-4 rounded-lg bg-white/60 p-4">
                    <p className="mb-2 text-sm font-medium text-[#00A870]">综合诊断</p>
                    <ul className="space-y-1.5">
                      {result.merged.diagnosis.map((d, i) => (
                        <li key={i} className="text-sm leading-relaxed text-[#4E5969]">
                          <InlineBold text={d} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.merged.commonWeakPoints.length > 0 && (
                  <div className="mb-4">
                    <p className="mb-2 text-sm font-medium text-[#00A870]">
                      跨卷共性薄弱点（多份卷都失分）
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {result.merged.commonWeakPoints.map((k, i) => (
                        <span
                          key={i}
                          className="rounded-full bg-rose-950/50 px-3 py-1 text-xs text-[#F53F3F]"
                        >
                          {k.knowledgePoint} · 累计失 {k.lostScore} 分（{(k.papers?.length ?? 0)} 份）
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {result.merged.commonErrorPatterns.length > 0 && (
                  <div>
                    <p className="mb-2 text-sm font-medium text-[#00A870]">跨卷共性错因</p>
                    <div className="flex flex-wrap gap-2">
                      {result.merged.commonErrorPatterns.map((e, i) => (
                        <span
                          key={i}
                          className="rounded-full bg-amber-950/50 px-3 py-1 text-xs text-[#D97706]"
                        >
                          {e.name} · {(e.papers?.length ?? 0)} 份
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 每份试卷 */}
            {result.papers.map((p, pi) => (
              <section key={pi} className="space-y-4">
                <div className="flex flex-wrap items-baseline gap-3">
                  <h3 className="text-lg font-semibold text-[#1D2129]">
                    {p.examName}
                    {p.examDate ? `（${p.examDate}）` : ''}
                  </h3>
                  {p.summary && (
                    <span className="text-sm text-[#4E5969]">
                      {p.summary.totalScore}/{p.summary.fullScore} 分 · 错题{' '}
                      {p.summary.wrongCount} 题
                      {p.summary.needConfirmCount > 0 && ` · 待确认 ${p.summary.needConfirmCount} 题`}
                    </span>
                  )}
                </div>

                {/* ★ 主脑视觉复核：pending/reviewing 显示旋转条，done 显示已复核 */}
                {(p.brainReview?.state === 'pending' || p.brainReview?.state === 'reviewing') && (
                  <div className="mb-3 flex items-center gap-2 rounded-lg border border-indigo-500/50 bg-indigo-950/30 px-3 py-2 text-xs text-[#165DFF]">
                    <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-indigo-300 border-t-transparent" />
                    <span className="font-semibold">AI 深度复核中…</span>
                    <span>
                      {brainReviewing[p.brainReview.reviewId]
                        ? `已完成 ${brainReviewing[p.brainReview.reviewId].done}/${brainReviewing[p.brainReview.reviewId].total} 题`
                        : `${p.brainReview.pendingCount} 道低置信题已交主脑视觉复核，结论将自动更新（不再停留在“待确认”）`}
                    </span>
                  </div>
                )}
                {p.brainReview?.state === 'done' && (
                  <div className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-950/30 px-3 py-2 text-xs text-[#00A870]">
                    <span className="font-semibold">✓ 主脑复核完成</span>
                    <span>低置信题已由主脑视觉逐题认读并给出权威结论，判卷分数已自动更新</span>
                  </div>
                )}

                {/* ★ Step 1：本卷深度诊断报告（教研级颗粒度，主内容） */}
                {p.deepReport && (
                  <div className="rounded-xl border border-blue-900/50 bg-blue-950/20 p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-base font-semibold text-[#165DFF]">本卷深度诊断报告</h4>
                      <span className="text-[11px] text-[#86909C]">
                        {p.deepFallback ? '（AI 不可用，按结构化数据生成）' : `AI 生成${p.deepProvider ? ` · ${p.deepProvider}` : ''}`}
                        {p.deepMissing?.length ? ` · 缺失小节：${p.deepMissing.join('、')}` : ''}
                      </span>
                    </div>
                    {(p.dataConflict || p.deepValidationFailed) && (
                      <div className="mb-3 rounded-lg border border-red-500/60 bg-red-950/40 px-3 py-2 text-xs font-medium text-[#F53F3F]">
                        部分数据存在异常，请核对原始试卷
                        {p.deepError ? `（${p.deepError}）` : ''}
                      </div>
                    )}
                    {/* 友好提示：卷面大量空白/未识别时，不生硬报错，给出可操作建议（防背锅） */}
                    {p.summary && p.rows?.length > 0 && p.summary.needConfirmCount > 0 &&
                      p.summary.needConfirmCount / p.rows.length >= 0.3 && (
                      <div className="mb-3 rounded-lg border border-amber-500/50 bg-amber-950/25 px-3 py-2 text-xs text-[#D97706]">
                        <span className="font-semibold">提示：</span>
                        当前卷面存在大量空白/未识别区域（{p.summary.needConfirmCount}/{p.rows.length} 题待确认），
                        请检查是否漏传了答题卡，或照片是否清晰。你仍可参考下方逐题数据人工核对。
                      </div>
                    )}
                    <MarkdownContent content={p.deepReport} />
                  </div>
                )}

                {p.error ? (
                  <p className="rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-2 text-sm text-[#F53F3F]">
                    {p.error}
                  </p>
                ) : (
                  <>
                    <details className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
                      <summary className="cursor-pointer text-sm font-semibold text-[#4E5969]">
                        展开原始批改数据（全卷明细 · 错因表 · 视觉批改明细）
                      </summary>
                      <div className="mt-4 space-y-4">
                    {/* AI 降级提示：某服务欠费/故障时自动换用其它服务，结果可用但精度略降 */}
                    {p.aiNotice && (
                      <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-4 py-2 text-sm text-[#D97706]">
                        {p.aiNotice}
                      </p>
                    )}

                    {/* 逐题表 */}
                    <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
                      <h4 className="mb-3 text-sm font-semibold text-[#1D2129]">
                        一、整卷逐题情况（知识点 · 考察方向 · 得分）
                      </h4>
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr className="bg-white/80 text-left">
                              {['题号', '题型', '分值', '知识点（教材考点）', '高考权重', '考察方向', '难度', '学生答', '正确答案', '得分'].map((h) => (
                                <th key={h} className="border-b border-[#E5E6EB] px-2 py-1.5 font-medium text-[#4E5969]">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {p.rows.map((r, ri) => (
                              <tr key={r.no} className={ri % 2 ? 'bg-white/40' : ''}>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#1D2129]">{r.no}</td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">{r.qtype}</td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">{r.fullScore}</td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#00A870]/90">
                                  <div>{r.knowledgePointStandard || r.knowledgePoint || '—'}</div>
                                  {r.examPointStandard && (
                                    <div className="text-[10px] text-[#86909C]">
                                      {r.examPointStandard}
                                      {r.gkTopicName ? ` · ${r.gkTopicName}` : ''}
                                    </div>
                                  )}
                                </td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">
                                  {r.gaokaoScoreWeight != null ? (
                                    <span title={`近五年高考单卷均分 ${r.gaokaoScoreWeight} 分，占 ${r.gaokaoPct}%`}>
                                      {r.gaokaoScoreWeight}分
                                      <span className="ml-0.5 text-[10px] text-[#86909C]">
                                        ({r.gaokaoPct}%)
                                      </span>
                                    </span>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className="max-w-[320px] border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">
                                  {r.examineDirection || '—'}
                                </td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5">
                                  <span
                                    className={
                                      r.difficulty === '基础'
                                        ? 'text-[#00A870]'
                                        : r.difficulty === '中档'
                                          ? 'text-[#D97706]'
                                          : r.difficulty === '压轴'
                                            ? 'text-[#F53F3F]'
                                            : 'text-[#86909C]'
                                    }
                                  >
                                    {r.difficulty || '—'}
                                  </span>
                                </td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">
                                  {r.studentAnswer || '（空白）'}
                                </td>
                                <td className="border-b border-[#E5E6EB]/60 px-2 py-1.5 text-[#4E5969]">
                                  {r.standardAnswer || '（未知）'}
                                </td>
                                <td
                                  className={`border-b border-[#E5E6EB]/60 px-2 py-1.5 font-medium ${
                                    r.needConfirm
                                      ? 'text-[#86909C]'
                                      : r.correct
                                        ? 'text-[#00A870]'
                                        : 'text-[#F53F3F]'
                                  }`}
                                >
                                  {r.needConfirm ? '待确认' : r.score}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* 错因表 */}
                    <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
                      <h4 className="mb-3 text-sm font-semibold text-[#1D2129]">
                        二、错题错因分析
                      </h4>
                      {renderMarkdown(p.tables.wrong)}
                    </div>

                    {/* AI 视觉批改明细 */}
                    {p.rows.some((r: AnalysisRow) => r.scoredBy === 'vision') && (
                      <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/15 p-4">
                        <h4 className="mb-1 text-sm font-semibold text-[#00A870]">
                          三、AI 视觉批改明细（解答题）
                        </h4>
                        <p className="mb-3 text-[11px] text-[#86909C]">
                          AI 直接阅读手写答题原图，按踩点给分判定，并给出得分点对照与三步分析法结论
                        </p>
                        <div className="space-y-3">
                          {p.rows
                            .filter((r: AnalysisRow) => r.scoredBy === 'vision')
                            .map((r: AnalysisRow) => (
                              <div
                                key={r.no}
                                className="rounded-lg border border-[#E5E6EB] bg-white/50 p-3"
                              >
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="font-semibold text-[#1D2129]">
                                    第 {r.no} 题
                                  </span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 ${
                                      r.score >= r.fullScore
                                        ? 'bg-emerald-900/60 text-[#00A870]'
                                        : r.score > 0
                                          ? 'bg-amber-900/50 text-[#D97706]'
                                          : 'bg-red-950/60 text-[#F53F3F]'
                                    }`}
                                  >
                                    {r.score} / {r.fullScore} 分
                                  </span>
                                  {r.errorTypeName && (
                                    <span className="rounded bg-white px-1.5 py-0.5 text-[#4E5969]">
                                      {r.errorTypeName}
                                    </span>
                                  )}
                                  {r.lossNature && (
                                    <span className="text-[#86909C]">失分性质：{r.lossNature}</span>
                                  )}
                                </div>

                                {r.correctParts && r.correctParts.length > 0 && (
                                  <div className="mt-2 text-xs">
                                    <span className="text-[#00A870]">✓ 踩到的得分点：</span>
                                    <span className="text-[#4E5969]">
                                      {r.correctParts.join('；')}
                                    </span>
                                  </div>
                                )}
                                {r.missingParts && r.missingParts.length > 0 && (
                                  <div className="mt-1 text-xs">
                                    <span className="text-[#F53F3F]">✗ 缺失的得分点：</span>
                                    <span className="text-[#4E5969]">
                                      {r.missingParts.join('；')}
                                    </span>
                                  </div>
                                )}

                                {r.steps && (
                                  <div className="mt-2 space-y-1 rounded bg-white/60 px-2.5 py-2 text-xs text-[#4E5969]">
                                    {[
                                      ['① 审题是否有误', r.steps.step1],
                                      ['② 思路是否清晰', r.steps.step2],
                                      ['③ 中间卡点是什么', r.steps.step3],
                                    ]
                                      .filter(([, v]) => v)
                                      .map(([k, v]) => (
                                        <div key={k as string}>
                                          <span className="text-[#4E5969]">{k as string}：</span>
                                          {v as string}
                                        </div>
                                      ))}
                                  </div>
                                )}

                                {r.comment && (
                                  <p className="mt-2 text-xs italic text-[#D97706]/90">
                                    评语：{r.comment}
                                  </p>
                                )}
                              </div>
                            ))}
                        </div>
                      </div>
                    )}

                    {/* 汇总 */}
                    <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-4">
                      <h4 className="mb-3 text-sm font-semibold text-[#1D2129]">
                        {p.rows.some((r: AnalysisRow) => r.scoredBy === 'vision')
                          ? '四、归因汇总（错因排序 · 知识点排序）'
                          : '三、归因汇总（错因排序 · 知识点排序）'}
                      </h4>
                      {renderMarkdown(p.tables.summary)}
                    </div>
                      </div>
                    </details>
                  </>
                )}
              </section>
            ))}

            {/* ★ Step 2：多卷对比分析 */}
            {result.crossReport && (
              <section className="rounded-xl border border-emerald-900/60 bg-emerald-950/15 p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-[#00A870]">
                    多卷对比分析报告
                    {result.merged ? `（${result.merged.paperCount} 份）` : ''}
                  </h3>
                  <span className="text-[11px] text-[#86909C]">
                    {result.crossMissing?.length ? `缺失维度：${result.crossMissing.join('、')}` : '七维度完整'}
                  </span>
                </div>
                {result.papers.some((p) => p.dataConflict || p.deepValidationFailed) && (
                  <div className="mb-3 inline-flex rounded-md border border-red-500/60 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-[#F53F3F]">
                    部分数据存在异常，请核对原始试卷
                  </div>
                )}
                <MarkdownContent content={result.crossReport} />
              </section>
            )}

            {message && (
              <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-4 py-2 text-sm text-[#D97706]">
                {message}
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
