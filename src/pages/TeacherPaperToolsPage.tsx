/**
 * src/pages/TeacherPaperToolsPage.tsx —— 试卷工具箱
 *
 * 三个 Tab：
 *   1. 图片转 PDF —— 上传试卷图片 → 服务端生成 PDF → 下载
 *   2. 图片转 Word —— 上传试卷图片 → OCR 识别 + 原图嵌入 → 下载 docx
 *   3. 动画视频讲解 —— 输入题目 → AI 生成讲解脚本与动画分镜 → 浏览器录制导出视频
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import DashboardHeader from '../components/layout/DashboardHeader'
import ExplainAnimationView from '../components/paperTools/ExplainAnimationView'
import ExplainVideoRecorder from '../components/paperTools/ExplainVideoRecorder'
import MathRenderer from '../components/common/MathRenderer'
import ExamLayoutPreviewModal from '../components/paper/ExamLayoutPreviewModal'
import {
  buildExplainPackage,
  downloadBlob,
  generateExplainScript,
  generateExplainVideo,
  imagesToPdf,
  imagesToWord,
  parsePaperImages,
  pickImages,
  renderRebuiltPdf,
  type ExplainScript,
  type PaperToolImage,
  type StructuredPaper,
} from '../lib/paperTools'

type TabKey = 'pdf' | 'word' | 'video'

const TABS: { key: TabKey; label: string; desc: string }[] = [
  { key: 'pdf', label: '干净原卷 PDF', desc: 'AI 结构化重排 + KaTeX 矢量公式，不再拼贴原图' },
  { key: 'word', label: '干净原卷 Word', desc: '原生可编辑 OMML 公式 + 精准几何图，无乱码' },
  { key: 'video', label: '动画视频讲解', desc: 'AI 生成分镜，浏览器录制导出视频' },
]

const BASE_PIPELINE = ['AI正在提取题干', '公式转换中', '图片匹配中', '图形裁切与去手写', '生成排版...']

/** 重建卷配图来自原图裁切；在结果区与预览中明确告知，避免误当成矢量图 */
const REBUILD_FIGURE_HINT = '图为原图裁切，如需干净矢量图请切回“专家重绘”模式。'

/**
 * 同一次「上传 → 解析」会话的共享状态。
 * PDF / Word 两个 Tab 共用同一份结构化结果与 taskId：
 *   - 勾选解析付过 5 积分后，两个格式都能下载且后端只扣一次；
 *   - 刷新页面 → 模块重新加载 → 会话清空；重新上传 → taskId 更新。
 */
type GenerationSession = {
  images: PaperToolImage[]
  structured: StructuredPaper | null
  title: string
  generationId: string
}
let sharedSession: GenerationSession | null = null

function newGenerationId(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export default function TeacherPaperToolsPage() {
  const [tab, setTab] = useState<TabKey>('pdf')

  return (
    <div className="min-h-screen bg-white text-[#1D2129]">
      <DashboardHeader title="试卷工具箱" backTo="/teacher/dashboard" backLabel="返回工作台" featureNavRole="teacher" />
      <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6">
        <header className="mb-6">
          <h1 className="text-2xl font-bold text-[#1D2129]">试卷工具箱</h1>
          <p className="mt-1 text-sm text-[#4E5969]">
            图片试卷一键转 PDF / Word，AI 生成可播放的动画讲解并录制为视频
          </p>
        </header>

        {/* Tab 切换 */}
        <div className="mb-6 grid gap-2 sm:grid-cols-3">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`rounded-xl border px-4 py-3 text-left transition ${
                tab === t.key
                  ? 'border-cyan-400 bg-cyan-500/10'
                  : 'border-[#E5E6EB] bg-white/40 hover:border-[#E5E6EB]'
              }`}
            >
              <div
                className={`text-sm font-semibold ${
                  tab === t.key ? 'text-[#0A9FCF]' : 'text-[#4E5969]'
                }`}
              >
                {t.label}
              </div>
              <div className="mt-0.5 text-xs text-[#86909C]">{t.desc}</div>
            </button>
          ))}
        </div>

        {tab === 'pdf' && <StructuredExportPanel format="pdf" />}
        {tab === 'word' && <StructuredExportPanel format="word" />}
        {tab === 'video' && <ExplainVideoPanel />}
      </main>
    </div>
  )
}

// ---------------------------------------------------------------- 图片选择器

function ImagePicker({
  images,
  onChange,
  title,
  onError,
}: {
  images: PaperToolImage[]
  onChange: (imgs: PaperToolImage[]) => void
  title: string
  onError?: (message: string) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  // ★ 连续选图时 images prop 是渲染快照；异步 preprocess 期间再次选图会读到旧快照，
  //   导致 onChange 只带最后一批图片、把前面已选的覆盖掉。用 ref 持有的实时列表追加。
  const imagesRef = useRef(images)
  useEffect(() => { imagesRef.current = images }, [images])
  // ★ 保留用户选择顺序：批次之间按"点击选择的先后"串行处理。
  //   否则两批图并发预处理时，后选的小图先完成会被先追加，导致页序倒置。
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  // 「清空」后仍在预处理队列里的旧批次不得再写回
  const epochRef = useRef(0)

  const handleFiles = (files: FileList | null) => {
    if (!files) return
    // FileList 同步快照即用户本次的选择顺序（pickImages 内部也按该顺序逐个 await）
    const batch = Array.from(files)
    const epoch = epochRef.current
    queueRef.current = queueRef.current.then(async () => {
      if (epoch !== epochRef.current) return
      try {
        const picked = await pickImages(batch)
        if (epoch !== epochRef.current) return
        const next = [...imagesRef.current, ...picked].slice(0, 20)
        imagesRef.current = next
        onChange(next)
      } catch (e) {
        onError?.(e instanceof Error ? e.message : String(e))
      }
    })
  }

  const clearImages = () => {
    epochRef.current += 1
    imagesRef.current = []
    onChange([])
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => inputRef.current?.click()}
          className="rounded-lg border border-dashed border-[#E5E6EB] px-4 py-2.5 text-sm text-[#4E5969] hover:border-cyan-500 hover:text-[#0A9FCF]"
        >
          + 选择{title}
        </button>
        <span className="text-xs text-[#86909C]">
          已选 {images.length} 张 · <span className="font-medium text-[#0A9FCF]">按页序选择</span>
          （P1→P2→…，系统保留你的选择顺序；成卷最终按印刷题号重排）。
          <span className="ml-1">支持 JPG/PNG/PDF，最多 20 张；同一页可连拍多张，系统自动择优融合</span>
        </span>
        {images.length > 0 && (
          <button
            onClick={clearImages}
            className="text-xs text-[#86909C] underline hover:text-[#F53F3F]"
          >
            清空
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files)
          e.target.value = ''
        }}
      />
      {images.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
          {images.map((im, i) => (
            <div key={`${im.name}-${i}`} className="relative">
              <img
                src={im.previewUrl}
                alt={im.name}
                className="aspect-[3/4] w-full rounded-md border border-[#E5E6EB] object-cover"
              />
              <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 text-[10px] text-[#0A9FCF]">
                P{i + 1}
              </span>
              <button
                onClick={() => onChange(images.filter((_, k) => k !== i))}
                className="absolute right-1 top-1 rounded bg-black/70 px-1.5 text-[10px] text-[#F53F3F] hover:bg-red-600"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- 干净原卷（PDF / Word 共用管线）

function StructuredExportPanel({ format }: { format: 'pdf' | 'word' }) {
  const [images, setImages] = useState<PaperToolImage[]>(sharedSession?.images || [])
  const [structured, setStructured] = useState<StructuredPaper | null>(sharedSession?.structured || null)
  const [generationId, setGenerationId] = useState(sharedSession?.generationId || '')
  const [title, setTitle] = useState(sharedSession?.title || '')
  const [subject, setSubject] = useState('')
  const [paperSize, setPaperSize] = useState('A4')
  const [pageNumbers, setPageNumbers] = useState(true)
  const [answerMm, setAnswerMm] = useState(38)
  /** 配图模式：crop = 原图 1:1 保真（默认）；redraw = 矢量重绘（印刷级干净） */
  const [figureMode, setFigureMode] = useState<'crop' | 'redraw'>('redraw')
  /** 重建模式（重手写卷）：走 POST /api/paper/render（IR→docx→PDF），而非拼贴原图管线 */
  const [rebuildMode, setRebuildMode] = useState(false)
  /** 最近一次重建卷产物，结果区据此提示配图来源 */
  const [rebuiltResult, setRebuiltResult] = useState<{ filename: string; size: number } | null>(null)
  const [includeAnalysis, setIncludeAnalysis] = useState(false)
  const [includeAnimation, setIncludeAnimation] = useState(false)
  const [stage, setStage] = useState(-1)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 上传批次序号：旧批次的 OCR 返回不得覆盖新批次的 IR（否则只剩最后一批/最后一张）
  const uploadSeqRef = useRef(0)
  // 付费选项决定进度阶段：老师能明确看到解析/动画在做什么，而不是一个笼统的「处理中」
  const PIPELINE = [
    ...BASE_PIPELINE.slice(0, -1),
    ...(includeAnalysis ? ['正在生成逐题解析...'] : []),
    BASE_PIPELINE[BASE_PIPELINE.length - 1],
    ...(includeAnimation ? ['正在渲染动画讲解...'] : []),
  ]

  const stopProgress = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }
  const startProgress = (from = 0) => {
    stopProgress()
    setStage(from)
    timerRef.current = setInterval(() => setStage((s) => Math.min(PIPELINE.length - 1, s + 1)), 2200)
  }

  /** 上传即解析：自动识别试卷名称 + 结构化缓存，导出时不重复调用 AI */
  const handleImages = async (next: PaperToolImage[]) => {
    const seq = ++uploadSeqRef.current
    // 重新上传 = 新的一次生成任务，付费缓存随之失效
    sharedSession = { images: next, structured: null, title: sharedSession?.title || '', generationId: '' }
    setImages(next)
    setStructured(null)
    setGenerationId('')
    setMsg(null)
    setRebuiltResult(null)
    stopProgress()
    if (!next.length) { setStage(-1); setBusy(false); return }
    setBusy(true)
    startProgress(0)
    try {
      const parsed = await parsePaperImages(next)
      // ★ 记录这次 IR 的来源图片指纹；重建模式渲染前会核对，防止拿旧 IR 出卷。
      Object.assign(parsed, { sourceImageNames: next.map((i) => i.name) })
      if (seq !== uploadSeqRef.current) return   // 已被更新的上传批次取代，丢弃旧结果
      const id = newGenerationId()
      sharedSession = { ...sharedSession!, structured: parsed, generationId: id }
      setStructured(parsed)
      setGenerationId(id)
      setTitle((t) => t || parsed.title)
      setStage(PIPELINE.length - 1)
      setMsg({
        kind: 'ok',
        text: `已识别《${parsed.title}》：${parsed.stats?.questionCount || 0} 题、${parsed.stats?.mathCount || 0} 处公式；保留 ${parsed.stats?.figureCount || 0} 张图形（原图 1:1 精准裁切 ${(parsed.stats as any)?.originalCropFigures || 0} 张，已去手写与灰底），按题意过滤装饰性配图 ${parsed.stats?.skippedFigures || 0} 张。`,
      })
    } catch (e) {
      if (seq !== uploadSeqRef.current) return
      setStage(-1)
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) })
    } finally {
      if (seq === uploadSeqRef.current) { setBusy(false); stopProgress() }
    }
  }

  const run = async () => {
    if (!images.length && !structured) return
    setBusy(true)
    setMsg(null)
    setRebuiltResult(null)
    startProgress(1)
    try {
      let data = structured
      if (!data) {
        data = await parsePaperImages(images, rebuildMode
          ? { title, figureMode: 'crop', cropOnly: true }
          : { title, figureMode })
        Object.assign(data, { sourceImageNames: images.map((i) => i.name) })
        setStructured(data)
        if (!title) setTitle(data.title)
      }
      // ★ 重建模式硬校验：IR 必须来自当前全部选中图片，且图必须是原图裁切（禁止重绘）。
      //   连续选图/批次竞态可能让缓存 IR 只含最后一张；这里按文件名指纹核对并在必要时重解析。
      const fingerprint = (list: PaperToolImage[]) => list.map((i) => i.name).join('\u0001')
      const sourceNames = (data as any)?.sourceImageNames as string[] | undefined
      if (rebuildMode && images.length > 0) {
        const current = fingerprint(images)
        const parsedFrom = Array.isArray(sourceNames) ? fingerprint(sourceNames.map((name) => ({ name } as PaperToolImage))) : ''
        const figuresAllCrop = !Array.isArray(data?.figures) || data.figures.every((f: any) => !f?.dataUrl || f?.source === 'original-crop' || f?.source === 'figure-missing')
        if (parsedFrom !== current || !figuresAllCrop) {
          data = await parsePaperImages(images, { title, figureMode: 'crop', cropOnly: true })
          Object.assign(data, { sourceImageNames: images.map((i) => i.name) })
          setStructured(data)
          if (!title) setTitle(data.title)
        }
      }
      const taskId = generationId || newGenerationId()
      if (!generationId) setGenerationId(taskId)
      sharedSession = { images, structured: data, title: title || data.title, generationId: taskId }
      const docTitle = title || data.title
      const out = format === 'pdf'
        ? (rebuildMode
            ? await renderRebuiltPdf(data, {
                filename: `${docTitle || '重建卷'}_重建卷.pdf`,
                title: docTitle,
                figures: data.figures,
                layout: { paperSize, pageNumbers, answerSpace: answerMm },
              })
            : await imagesToPdf(images, {
                title: docTitle, paperSize, pageNumbers, structured: data, includeAnalysis, taskId,
                layout: { paperSize, pageNumbers, answerSpace: answerMm },
              }))
        : await imagesToWord(images, { title: docTitle, subject, structured: data, includeAnalysis, taskId })
      downloadBlob(out.blob, out.filename)
      if (format === 'pdf' && rebuildMode) {
        setRebuiltResult({ filename: out.filename, size: out.blob.size })
      }
      const parts = [`${out.filename}（${(out.blob.size / 1024 / 1024).toFixed(2)} MB）`]
      if (includeAnalysis) {
        parts.push(out.reused ? '逐题解析复用已购服务（未重复扣分）' : '逐题解析 -5 积分')
      }
      if (includeAnimation) {
        setStage(PIPELINE.length - 1)
        const pkg = await buildExplainPackage(data, { title: docTitle, subject: subject || '数学', grade: '高一', taskId })
        downloadBlob(pkg.blob, pkg.filename)
        parts.push(`${pkg.filename}（${(pkg.blob.size / 1024 / 1024).toFixed(2)} MB，${pkg.reused ? '动画复用已购服务（未重复扣分）' : '-15 积分'}）`)
      }
      setStage(PIPELINE.length)
      const freeTip = (includeAnalysis || includeAnimation)
        ? '；本次会话内切换 PDF / Word 不再扣分，刷新或重新上传后需重新购买'
        : ''
      setMsg({ kind: 'ok', text: `生成成功：${parts.join('；')}${freeTip}；生成失败已自动退费` })
    } catch (e) {
      setStage(-1)
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
      stopProgress()
    }
  }

  const progress = stage < 0 ? 0 : Math.min(100, ((stage + 1) / PIPELINE.length) * 100)

  return (
    <div className="space-y-5 rounded-xl border border-[#E5E6EB] bg-white/40 p-5">
      <ImagePicker
        images={images}
        onChange={(imgs) => void handleImages(imgs)}
        title="试卷图片"
        onError={(message) => setMsg({ kind: 'err', text: `图片预处理失败：${message}` })}
      />

      <div className={`grid gap-3 ${format === 'pdf' ? 'sm:grid-cols-4' : 'sm:grid-cols-2'}`}>
        <label className="block">
          <span className="mb-1 flex items-center gap-2 text-xs text-[#4E5969]">
            试卷标题
            {structured?.title && <span className="rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] text-[#0A9FCF]">AI 自动识别</span>}
          </span>
          <input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
              if (sharedSession) sharedSession.title = e.target.value
            }}
            placeholder="留空则从试卷页眉自动识别"
            className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
          />
        </label>
        {format === 'word' ? (
          <label className="block">
            <span className="mb-1 block text-xs text-[#4E5969]">副标题 / 说明（可选）</span>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="如：高一数学 · 原卷"
              className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
            />
          </label>
        ) : (
          <>
            <label className="block">
              <span className="mb-1 block text-xs text-[#4E5969]">纸张规格</span>
              <select
                value={paperSize}
                onChange={(e) => setPaperSize(e.target.value)}
                className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
              >
                <option value="A4">A4（最常用）</option>
                <option value="A3">A3</option>
                <option value="A5">A5</option>
                <option value="Letter">Letter</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 flex items-center gap-1 text-xs text-[#4E5969]">
                解答题作答区
                <span className="text-[10px] text-[#86909C]">毫米</span>
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={0}
                  max={220}
                  step={5}
                  value={answerMm}
                  onChange={(e) => setAnswerMm(Math.max(0, Math.min(220, Number(e.target.value) || 0)))}
                  className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
                />
                {[['无', 0], ['小', 22], ['中', 38], ['大', 62]].map(([l, v]) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setAnswerMm(v as number)}
                    className={`shrink-0 rounded-md px-2 py-1.5 text-xs ${answerMm === v ? 'bg-cyan-500 text-white' : 'bg-[#F2F3F5] text-[#4E5969] hover:bg-[#E5E6EB]'}`}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </label>
            <label className="flex items-end gap-2 pb-2">
              <input type="checkbox" checked={pageNumbers} onChange={(e) => setPageNumbers(e.target.checked)} className="h-4 w-4 accent-cyan-500" />
              <span className="text-sm text-[#4E5969]">显示页码</span>
            </label>
          </>
        )}
      </div>

      {/* 重建模式（重手写卷）：接 POST /api/paper/render，IR→docx→PDF */}
      {format === 'pdf' && (
        <label
          className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition ${
            rebuildMode ? 'border-cyan-500 bg-cyan-50/60' : 'border-[#E5E6EB] bg-white/40 hover:border-cyan-300'
          }`}
        >
          <input
            type="checkbox"
            checked={rebuildMode}
            onChange={(e) => { setRebuildMode(e.target.checked); setRebuiltResult(null) }}
            className="mt-0.5 h-4 w-4 shrink-0 accent-cyan-500"
          />
          <span>
            <span className="flex items-center gap-2 text-sm font-medium text-[#1D2129]">
              重建模式（重手写卷）
              {rebuildMode && <span className="rounded bg-cyan-500 px-1.5 py-0.5 text-[10px] text-white">已启用</span>}
            </span>
            <span className="mt-1 block text-xs text-[#4E5969]">
              上传图片 → AI 结构化 IR → <code className="rounded bg-[#F2F3F5] px-1">POST /api/paper/render</code>
              {' '}→ 重新手写排版生成 PDF（文字与公式为 KaTeX 矢量排版；配图为原图裁切）。关闭则走原「干净原卷」管线。
            </span>
          </span>
        </label>
      )}

      {/* 配图处理方式：保真 or 干净，由老师选 */}
      {format === 'pdf' && !rebuildMode && (
        <div className="rounded-lg border border-[#E5E6EB] bg-[#FAFBFC] px-4 py-3">
          <div className="mb-2 text-xs font-medium text-[#4E5969]">配图处理方式</div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setFigureMode('crop')}
              className={`rounded-lg border px-3 py-2 text-left text-xs transition ${figureMode === 'crop' ? 'border-cyan-500 bg-cyan-50 text-[#0A9FCF]' : 'border-[#E5E6EB] bg-white text-[#4E5969] hover:border-cyan-300'}`}
            >
              <div className="font-medium">原图保真</div>
              <div className="mt-0.5 text-[11px] opacity-80">原卷图形原样裁切；照片清晰无手写时可选</div>
            </button>
            <button
              type="button"
              onClick={() => setFigureMode('redraw')}
              className={`rounded-lg border px-3 py-2 text-left text-xs transition ${figureMode === 'redraw' ? 'border-cyan-500 bg-cyan-50 text-[#0A9FCF]' : 'border-[#E5E6EB] bg-white text-[#4E5969] hover:border-cyan-300'}`}
            >
              <div className="font-medium">专家矢量重绘（推荐）</div>
              <div className="mt-0.5 text-[11px] opacity-80">解析几何结构→按约束算坐标→3D 渲染→与原图比对达标才交付</div>
            </button>
          </div>
          <p className="mt-2 text-[11px] text-[#86909C]">
            默认走专家重绘：学生手写、灰底、歪斜都不会进入成品卷，且会用相似度校验确保图形不画歪。
          </p>
        </div>
      )}

      {/* 增值服务：付费勾选项（服务端二次校验扣分，生成失败自动退还） */}
      <div className="rounded-lg border border-[#E5E6EB] bg-[#FAFBFC] px-4 py-3">
        <div className="mb-2 text-xs font-medium text-[#4E5969]">增值服务（勾选后服务端扣积分，生成失败自动退还）</div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#1D2129]">
            <input type="checkbox" checked={includeAnalysis} onChange={(e) => setIncludeAnalysis(e.target.checked)} className="h-4 w-4 accent-cyan-500" />
            生成逐题解析 <span className="font-medium text-[#F53F3F]">（消耗 5 积分）</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#1D2129]">
            <input type="checkbox" checked={includeAnimation} onChange={(e) => setIncludeAnimation(e.target.checked)} className="h-4 w-4 accent-cyan-500" />
            <span>
              生成 AI 动画讲解 <span className="font-medium text-[#F53F3F]">（消耗 15 积分）</span>
              <span className="ml-2 text-[11px] text-[#86909C]">包含前 3 道核心大题的动画，如需全卷请分批生成</span>
            </span>
          </label>
        </div>
        <p className="mt-2 text-[11px] text-[#86909C]">
          逐题解析排在试卷末尾（答案 + 解析，公式可编辑）；动画讲解打包为可直接打开的 HTML 播放器 + 配音稿。
          <span className="ml-1 text-[#0A9FCF]">一次付费后，本次上传可免费切换下载 PDF 和 Word 两个版本，刷新或重新上传后失效。</span>
        </p>
      </div>

      {stage >= 0 && (
        <div className="rounded-lg border border-[#E5E6EB] bg-[#F7F9FC] px-4 py-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E5E6EB]">
            <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all duration-500" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
            {PIPELINE.map((label, i) => (
              <span key={label} className={stage >= i ? 'font-medium text-[#0A9FCF]' : 'text-[#86909C]'}>
                {stage > i ? '✓ ' : ''}{label}
              </span>
            ))}
          </div>
        </div>
      )}

      {structured?.warnings && structured.warnings.length > 0 && (
        <div className="rounded-lg border border-[#FFD666] bg-[#FFFBE6] px-4 py-3 text-xs text-[#874D00]">
          <div className="mb-1 font-semibold">以下位置已留白，请核对原图：</div>
          <ul className="list-inside list-disc space-y-0.5">
            {structured.warnings.slice(0, 6).map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={run}
          disabled={busy || (!images.length && !structured)}
          className="rounded-lg bg-gradient-to-r from-cyan-500 to-blue-500 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        >
          {busy
            ? 'AI 正在处理…'
            : format === 'pdf'
              ? (rebuildMode ? '重建并重写出卷 PDF' : '生成并下载干净 PDF')
              : '生成并下载干净 Word'}
        </button>
        {format === 'pdf' && structured?.markdown && (
          <button
            onClick={() => setPreviewOpen(true)}
            className="rounded-lg border border-[#165DFF]/40 bg-[#165DFF]/5 px-4 py-2.5 text-sm font-medium text-[#165DFF] transition hover:bg-[#165DFF]/10"
          >
            预览新版式（双栏/配色/答题区）
          </button>
        )}
        {msg && (
          <span className={`text-sm ${msg.kind === 'ok' ? 'text-[#00A870]' : 'text-[#F53F3F]'}`}>
            {msg.text}
          </span>
        )}
      </div>

      {/* 重建结果：明确配图来源，避免老师误把原图裁切当成矢量重绘 */}
      {format === 'pdf' && rebuildMode && rebuiltResult && (
        <div className="rounded-lg border border-[#FFD666] bg-[#FFFBE6] px-4 py-3 text-xs text-[#874D00]">
          <div className="font-semibold text-[#00A870]">
            ✓ 重建卷已生成：{rebuiltResult.filename}（{(rebuiltResult.size / 1024 / 1024).toFixed(2)} MB）
          </div>
          <div className="mt-1.5 flex items-start gap-1.5">
            <span aria-hidden="true">⚠</span>
            <span>{REBUILD_FIGURE_HINT}</span>
          </div>
        </div>
      )}

      <p className="text-xs text-[#86909C]">
        {format === 'pdf'
          ? rebuildMode
            ? '重建模式：结构化 IR 送 /api/paper/render，服务端按试卷排版引擎重新手写出卷，公式为 KaTeX 矢量、文字可选中。'
            : '视觉模型重排题干 → KaTeX 矢量公式 → 几何图精准裁切 → 高精度 PDF；文字可选中，不再是整页图片。'
          : '与教辅书工坊同源的 Pandoc 管线：公式生成 Word 原生 OMML（可双击编辑），图形占位符替换为裁切图并居中。'}
      </p>

      <ExamLayoutPreviewModal
        open={previewOpen}
        markdown={structured?.markdown || ''}
        figures={(structured?.figures || []) as any}
        title={structured?.title || title || '试卷'}
        figureNote={format === 'pdf' && rebuildMode ? REBUILD_FIGURE_HINT : undefined}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  )
}

// ---------------------------------------------------------------- 动画视频讲解

function ExplainVideoPanel() {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [analysis, setAnalysis] = useState('')
  const [subject, setSubject] = useState('数学')
  const [grade, setGrade] = useState('高二')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [script, setScript] = useState<ExplainScript | null>(null)
  const [plan, setPlan] = useState<{ width: number; height: number; fps: number; totalDuration: number; mimeCandidates: string[] } | null>(null)
  const [recorded, setRecorded] = useState<{ blob: Blob; filename: string } | null>(null)
  const [sceneIdx, setSceneIdx] = useState(0)

  const run = useCallback(async () => {
    if (!question.trim()) {
      setMsg({ kind: 'err', text: '请先填写题目' })
      return
    }
    setBusy(true)
    setMsg(null)
    setRecorded(null)
    try {
      const r = await generateExplainVideo({ question, answer, analysis, subject, grade })
      setScript(r.script)
      setPlan(r.videoPlan)
      setSceneIdx(0)
      setMsg({
        kind: 'ok',
        text: `脚本已生成：${r.script.scenes.length} 幕，约 ${r.videoPlan.totalDuration} 秒`,
      })
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }, [question, answer, analysis, subject, grade])

  return (
    <div className="space-y-5">
      <div className="space-y-4 rounded-xl border border-[#E5E6EB] bg-white/40 p-5">
        <label className="block">
          <span className="mb-1 block text-xs text-[#4E5969]">题目（必填）</span>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            rows={4}
            placeholder="粘贴题干，支持 LaTeX 公式，如：已知函数 $f(x)=x^2-2x+3$，求 $f(1)$ 的值并说明最小值。"
            className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-[#4E5969]">标准答案（可选，提升判定准确度）</span>
            <input
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs text-[#4E5969]">学科</span>
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-[#4E5969]">年级</span>
              <input
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
              />
            </label>
          </div>
        </div>

        <label className="block">
          <span className="mb-1 block text-xs text-[#4E5969]">解析 / 讲评要点（可选）</span>
          <textarea
            value={analysis}
            onChange={(e) => setAnalysis(e.target.value)}
            rows={3}
            placeholder="学生最容易错在哪一步、课堂上要强调什么"
            className="w-full rounded-lg border border-[#E5E6EB] bg-white px-3 py-2 text-sm text-[#1D2129] outline-none focus:border-cyan-500"
          />
        </label>

        <div className="flex items-center gap-3">
          <button
            onClick={run}
            disabled={busy}
            className="rounded-lg bg-gradient-to-r from-violet-500 to-cyan-500 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
          >
            {busy ? 'AI 正在设计分镜…' : '生成讲解脚本与动画'}
          </button>
          {msg && (
            <span className={`text-sm ${msg.kind === 'ok' ? 'text-[#00A870]' : 'text-[#F53F3F]'}`}>
              {msg.text}
            </span>
          )}
        </div>
      </div>

      {script && (
        <>
          <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-5">
            <h2 className="mb-3 text-sm font-semibold text-[#1D2129]">
              讲解脚本 · {script.topic}
              <span className="ml-2 rounded bg-[#F2F3F5]/70 px-2 py-0.5 text-xs text-[#4E5969]">
                {script.difficulty}
              </span>
            </h2>
            <p className="mb-3 text-sm text-[#4E5969]">{script.summary}</p>

            {script.knowledgePoints.length > 0 && (
              <div className="mb-4 flex flex-wrap gap-2">
                {script.knowledgePoints.map((k) => (
                  <span
                    key={k.name}
                    title={k.brief}
                    className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs text-[#0A9FCF]"
                  >
                    {k.name}
                  </span>
                ))}
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              {/* 分镜列表 */}
              <div className="space-y-2">
                {script.scenes.map((s, i) => (
                  <button
                    key={s.index}
                    onClick={() => setSceneIdx(i)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
                      i === sceneIdx
                        ? 'border-cyan-400 bg-cyan-500/10'
                        : 'border-[#E5E6EB] bg-white/30 hover:border-[#E5E6EB]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#1D2129]">
                        {s.index}. {s.title}
                      </span>
                      <span className="rounded bg-[#F2F3F5]/70 px-1.5 py-0.5 text-[11px] text-[#4E5969]">
                        {s.animation.type} · {s.duration}s
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-3 text-xs text-[#4E5969]">{s.narration}</p>
                    {s.boardText.length > 0 && (
                      <div className="mt-1.5 space-y-0.5">
                        {s.boardText.map((b, k) => (
                          <div key={k} className="text-[11px] text-[#86909C]">
                            · {b}
                          </div>
                        ))}
                      </div>
                    )}
                  </button>
                ))}
              </div>

              {/* 动画预览 */}
              <div className="space-y-3">
                <ExplainAnimationView
                  scene={script.scenes[sceneIdx]}
                  width={520}
                  height={293}
                  showCaption
                />
                <div className="rounded-lg border border-[#E5E6EB] bg-white/60 p-3">
                  <div className="mb-1 text-xs font-medium text-[#4E5969]">本幕口播稿</div>
                  <p className="text-sm leading-relaxed text-[#4E5969]">
                    {script.scenes[sceneIdx]?.narration}
                  </p>
                  {script.scenes[sceneIdx]?.animation.latex && (
                    <div className="mt-3 rounded bg-white/80 p-2 text-[#1D2129]">
                      <MathRenderer
                        text={`$${script.scenes[sceneIdx].animation.latex}$`}
                        displayMode
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {(script.pitfalls.length > 0 || script.boardSummary.length > 0) && (
              <div className="mt-4 grid gap-3 lg:grid-cols-2">
                {script.pitfalls.length > 0 && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                    <div className="mb-1.5 text-xs font-semibold text-[#D97706]">⚠ 易错点提醒</div>
                    <ul className="space-y-1 text-sm text-amber-100/90">
                      {script.pitfalls.map((p, i) => (
                        <li key={i}>· {p}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {script.boardSummary.length > 0 && (
                  <div className="rounded-lg border border-[#E5E6EB] bg-white/40 p-3">
                    <div className="mb-1.5 text-xs font-semibold text-[#4E5969]">板书总结</div>
                    <ul className="space-y-1 text-sm text-[#4E5969]">
                      {script.boardSummary.map((b, i) => (
                        <li key={i}>· {b}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 视频录制 */}
          <div className="rounded-xl border border-[#E5E6EB] bg-white/40 p-5">
            <h2 className="mb-3 text-sm font-semibold text-[#1D2129]">🎬 录制讲解视频</h2>
            <ExplainVideoRecorder
              script={script}
              plan={plan as never}
              onRecorded={(blob, filename) => {
                setRecorded({ blob, filename })
                downloadBlob(blob, filename)
              }}
            />
            {recorded && (
              <div className="mt-3 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-[#00A870]">
                视频已生成并下载：{recorded.filename}（{(recorded.blob.size / 1024 / 1024).toFixed(1)} MB）
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
