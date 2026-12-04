/**
 * 教辅书 / 试卷 Web 排版工作台（MVP）
 *
 * 设计：
 *  - 一套 Block 数据（Tiptap HTML），两套模板 CSS（讲义 / 试卷）
 *  - 编辑即所见：纸张区域样式与导出 PDF 对齐（蓝线分割、解析灰底）
 *  - 解析用引用块表达，导出时渲染成"解析"灰底区
 *  - 草稿自动存 localStorage（MVP），后续接后端草稿态
 */
import NotificationBell from '../../components/layout/NotificationBell'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { DOMSerializer } from '@tiptap/pm/model'
import { MathInline, MathBlock } from '../../components/editor/MathInlineNode'
import MathLiveDialog from '../../components/editor/MathLiveDialog'
import GGBBoardDialog from '../../components/editor/GGBBoardDialog'
import { GGBImage, decodeXml } from '../../components/editor/GGBImageNode'
import { addImageAIView } from '../../components/editor/ImageWithAI'
import QuestionPickerDialog, { type PickedQuestion } from '../../components/editor/QuestionPickerDialog'
import { SourceQid } from '../../components/editor/SourceParagraph'
import { Dynamic3DCard, encodePayload } from '../../components/editor/Dynamic3DCard'
import { ExampleContainer } from '../../components/editor/LosslessExampleNode'
import Dynamic3DDialog from '../../components/editor/Dynamic3DDialog'
import DataSchemaAdapter from '../../lib/dataSchemaAdapter'
import 'katex/dist/katex.min.css'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import Underline from '@tiptap/extension-underline'
// 轻量内联图标，避免引入图标库依赖
const Icon = ({ d, className = 'h-4 w-4' }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
    <path d={d} />
  </svg>
)
const ICONS = {
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15Z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2zM17 21v-8H7v8M7 3v5h8',
  quote: 'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2-2-2H4c-1.25 0-2 .75-2 2v4c0 1.25.75 2 2 2h3M15 21c3 0 7-1 7-8V5c0-1.25-.757-2-2-2h-4c-1.25 0-2 .75-2 2v4c0 1.25.75 2 2 2h3',
  sigma: 'M18 4H6l6 8-6 8h12',
  plus: 'M12 5v14M5 12h14',
  shape: 'M3 3h7v7H3zM14 14h7v7h-7zM12 3v7M3 12h7',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-3.5-3.5',
  cube3d: 'M12 2 3 7v10l9 5 9-5V7l-9-5zM3 7l9 5 9-5M12 12v10',
}

type Template = 'handout' | 'exam'

const DRAFT_KEY = 'huaqi.handout.draft.v1'

const DEFAULT_DOC = `
<h1>第一章　函数的单调性与最值</h1>
<p>高三数学 · 一轮复习讲义　｜　华祺云师AI</p>

<h2>一、知识梳理</h2>
<p>设函数 <strong>f(x)</strong> 的定义域为 I，区间 D ⊆ I。若对任意 x₁、x₂ ∈ D 且 x₁ &lt; x₂，都有 f(x₁) &lt; f(x₂)，则称 f(x) 在 D 上<strong>单调递增</strong>；反之则单调递减。</p>
<p>判断单调性的三条常用路径：定义法、导数法、复合函数同增异减。</p>

<h2>二、典例精讲</h2>
<p><strong>例 1</strong>　已知函数 f(x) = x³ − 3x² + 1，求其单调区间与极值。</p>
<blockquote>
<p>求导得 f′(x) = 3x² − 6x = 3x(x − 2)。</p>
<p>令 f′(x) &gt; 0，得 x &lt; 0 或 x &gt; 2，故单调递增区间为 (−∞, 0) 与 (2, +∞)；</p>
<p>令 f′(x) &lt; 0，得 0 &lt; x &lt; 2，故单调递减区间为 (0, 2)。</p>
<p>于是 x = 0 处取极大值 f(0) = 1，x = 2 处取极小值 f(2) = −3。</p>
</blockquote>

<p><strong>例 2</strong>　设 f(x) = ln x − ax，讨论 f(x) 的单调性。</p>
<blockquote>
<p>定义域为 (0, +∞)，f′(x) = 1/x − a。</p>
<p>当 a ≤ 0 时，f′(x) &gt; 0 恒成立，f(x) 在 (0, +∞) 上单调递增；</p>
<p>当 a &gt; 0 时，f(x) 在 (0, 1/a) 上单调递增，在 (1/a, +∞) 上单调递减。</p>
</blockquote>

<h2>三、易错提醒</h2>
<p>① 单调区间必须写成区间形式，多个单调区间之间用「和」连接，不能用「∪」；</p>
<p>② 含参讨论时，务必先明确定义域，再按参数临界值分类。</p>
`

const EDITOR_CSS = `
.handout-prose { font-family: "Songti SC","STSong",SimSun,"Noto Serif CJK SC",serif;
  font-size: 11pt; line-height: 1.75; color: #1a1a1a; }
.handout-prose h1 { font-family: "Heiti SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;
  font-size: 20pt; font-weight: 700; text-align: center; margin: 0 0 2mm; letter-spacing: .5px; }
.handout-prose h1 + p { text-align:center; color:#5b6472; font-size:10pt; margin:0 0 6mm; }
.handout-prose h1::after { content:''; display:block; margin:4mm auto 0; width:100%; height:0;
  border-bottom:2.5pt solid #1d4ed8; background:#1d4ed8; }
.handout-prose h2 { font-family:"Heiti SC","Microsoft YaHei",sans-serif; font-size:14pt; font-weight:700;
  color:#1d4ed8; margin:8mm 0 3mm; padding-left:3mm; border-left:4pt solid #1d4ed8; line-height:1.4; }
.handout-prose h3 { font-family:"Heiti SC","Microsoft YaHei",sans-serif; font-size:12pt; font-weight:700; margin:5mm 0 2mm; }
.handout-prose p { margin:0 0 2.5mm; text-align:justify; }
.handout-prose strong { font-weight:700; }
.handout-prose ul,.handout-prose ol { margin:0 0 3mm; padding-left:7mm; }
.handout-prose li { margin:0 0 1.5mm; }
.handout-prose blockquote { margin:3mm 0 5mm; padding:3mm 4mm; background:#f7f8fa;
  border-left:3pt solid #c7d2fe; border-radius:0 2pt 2pt 0; font-size:10.5pt; color:#333a45; line-height:1.7; }
.handout-prose blockquote p:last-child { margin-bottom:0; }
.handout-prose blockquote::before { content:'解析'; display:block; font-family:"Heiti SC","Microsoft YaHei",sans-serif;
  font-size:9pt; font-weight:700; color:#1d4ed8; margin-bottom:1.5mm; letter-spacing:1px; }
.handout-prose img { max-width:80%; max-height:70mm; object-fit:contain; display:block; margin:3mm auto; }
.handout-prose hr { border:0; border-top:.8pt dashed #cfd6e4; margin:5mm 0; }
.handout-prose table { width:100%; border-collapse:collapse; margin:3mm 0; font-size:10.5pt; }
.handout-prose td,.handout-prose th { border:.6pt solid #d5dae2; padding:2mm 2.5mm; text-align:left; }
.handout-prose th { background:#f2f5fa; font-weight:700; }
.handout-prose .is-editor-empty:first-child::before { content: attr(data-placeholder);
  float:left; color:#adb5bd; pointer-events:none; height:0; }
.handout-prose .ProseMirror { outline:none; min-height: 900px; }
.handout-prose .ProseMirror:focus { outline:none; }
/* 公式节点：悬浮删除按钮 */
.handout-prose .math-node .math-del { position:absolute; top:-9px; right:-9px; width:18px; height:18px;
  border-radius:9999px; background:#ef4444; color:#fff; font-size:13px; line-height:16px; text-align:center;
  opacity:0; transition:opacity .12s; border:0; cursor:pointer; z-index:5; }
.handout-prose .math-node:hover .math-del { opacity:1; }
/* 矩阵列间距过窄，稍作放宽 */
.handout-prose .katex .mtable .col-align-c > .vlist-t,
.handout-prose .katex .mtable .col-align-l > .vlist-t,
.handout-prose .katex .mtable .col-align-r > .vlist-t { padding: 0 0.18em; }
/* 动态 3D 演示卡片（编辑态与导出态共用） */
.dynamic-3d-card { margin:4mm 0; padding:3mm; border:1px solid #ddd6fe; border-radius:2mm;
  background:linear-gradient(180deg,#faf9ff 0%,#fff 100%); page-break-inside:avoid; }
.dynamic-3d-card .d3d-head { display:flex; align-items:center; gap:2mm; margin-bottom:2mm;
  font-family:"Heiti SC","Microsoft YaHei",sans-serif; }
.dynamic-3d-card .d3d-badge { display:inline-block; padding:.4mm 1.8mm; border-radius:1mm;
  background:#6d28d9; color:#fff; font-size:8.5pt; font-weight:700; letter-spacing:.5px; }
.dynamic-3d-card .d3d-title { font-size:10.5pt; font-weight:700; color:#4c1d95; }
.dynamic-3d-card .d3d-frames { display:flex; gap:2mm; }
.dynamic-3d-card .d3d-frame { flex:1; min-width:0; border:1px solid #e9e4f5; border-radius:1mm;
  background:#fff; text-align:center; overflow:hidden; }
.dynamic-3d-card .d3d-frame img { display:block; width:100%; height:26mm; object-fit:contain; margin:0; }
.dynamic-3d-card .d3d-frame span { display:block; padding:.5mm 0; font-size:8.5pt; color:#6b7280;
  border-top:1px solid #f1eef8; }
.dynamic-3d-card .d3d-foot { display:flex; align-items:center; gap:3mm; margin-top:2.5mm; }
.dynamic-3d-card .d3d-play { display:inline-flex; align-items:center; gap:1.2mm; padding:1mm 2.6mm;
  border-radius:1.2mm; background:#6d28d9; color:#fff; font-size:9pt; font-weight:700; text-decoration:none; cursor:pointer; }
.dynamic-3d-card .d3d-hint { font-size:8.5pt; color:#6b7280; }
.dynamic-3d-card .d3d-del { margin-left:auto; border:0; background:transparent; color:#ef4444;
  font-size:15px; line-height:1; cursor:pointer; opacity:.65; }
.dynamic-3d-card:hover .d3d-del { opacity:1; }
`

/** 3D 弹窗代数区前端兜底：同源 iframe 直接注入样式，跨域则静默跳过（服务端已封杀） */
const GGB_NO_ALGEBRA_CSS = `#ggb .AlgebraView,#ggb .algebraView,#ggb [class*="AlgebraView"],#ggb [id*="algebraView"],
#ggb [class*="algebra-input"],#ggb [id*="algebraInput"],.AlgebraView,.algebraView,[class*="AlgebraView"],[id*="algebraView"]{
display:none!important;visibility:hidden!important;width:0!important;height:0!important;overflow:hidden!important}`
function stripGgbAlgebra(iframe: HTMLIFrameElement | null) {
  try {
    const doc = iframe?.contentDocument
    if (!doc?.head) return
    const id = 'huaqi-no-algebra-css'
    if (doc.getElementById(id)) return
    const style = doc.createElement('style')
    style.id = id
    style.textContent = GGB_NO_ALGEBRA_CSS
    doc.head.appendChild(style)
    // GGB 可能延迟重建 DOM，二次注入确保新节点也被覆盖
    window.setTimeout(() => {
      try {
        const d = iframe?.contentDocument
        if (!d?.head || d.getElementById(id)) return
        const s = d.createElement('style'); s.id = id; s.textContent = GGB_NO_ALGEBRA_CSS; d.head.appendChild(s)
      } catch { /* ignore */ }
    }, 600)
  } catch { /* 跨域 iframe：服务端生成的 HTML 已自带封杀样式 */ }
}

export default function TeacherHandoutStudioPage() {
  const [template, setTemplate] = useState<Template>('handout')
  const [title, setTitle] = useState('第一章　函数的单调性与最值')
  const [savedAt, setSavedAt] = useState<string>('')
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [mathOpen, setMathOpen] = useState(false)
  const [mathLatex, setMathLatex] = useState('')
  const [mathBlock, setMathBlock] = useState(false)
  const [mathPos, setMathPos] = useState<number | null>(null)
  const [ggbOpen, setGgbOpen] = useState(false)
  const [ggbXml, setGgbXml] = useState('')
  const [ggbPos, setGgbPos] = useState<number | null>(null)
  const [dynOpen, setDynOpen] = useState(false)
  const [dynInitial, setDynInitial] = useState('')
  const [dynPreviewUrl, setDynPreviewUrl] = useState('')
  const [dynPreviewTitle, setDynPreviewTitle] = useState('')
  const [qOpen, setQOpen] = useState(false)
  const sourceIdsRef = useRef<string[]>([])  // 引用过的题库题 id（仅溯源，不锁死编辑）
  const [docId, setDocId] = useState('')
  const [baseUpdatedAt, setBaseUpdatedAt] = useState('')  // 乐观锁基线
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [resourceSaving, setResourceSaving] = useState('')
  const [toast, setToast] = useState('')
  const saveTimer = useRef<number | null>(null)
  const readyRef = useRef(false)  // 恢复完成前不自动保存，避免把空文档覆盖上去
  const savingRef = useRef(false) // 保存串行化，防止两次 PATCH 并发拿同一个 baseUpdatedAt 撞 409
  const pendingRef = useRef(false)
  const baseRef = useRef('')  // 乐观锁基线用 ref，避免 useCallback 闭包拿到旧值

  // 文档接口（Bearer 身份，后端按 teacher_id 隔离）
  const api = useCallback(async (path: string, opts: RequestInit = {}) => {
    const token = localStorage.getItem('huaqi.auth.token') || ''
    const res = await fetch(`/api/teacher/handout-documents${path}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers || {}),
      },
    })
    const j = await res.json().catch(() => ({}))
    if (res.status === 409) {
      const e: any = new Error(j?.message || '文档已在其他地方更新')
      e.code = 'CONFLICT'
      throw e
    }
    return j
  }, [])

  const editor = useEditor({
    extensions: [
      StarterKit,
      SourceQid,  // 给段落挂 data-src-qid（全局属性，不替换节点）
      Underline,
      addImageAIView(GGBImage).configure({ inline: false, allowBase64: true }),
      MathInline,
      MathBlock,
      Dynamic3DCard,
      ExampleContainer,
    ],
    content: DEFAULT_DOC,
    editorProps: {
      attributes: { class: 'handout-prose' },
    },
  })

  // 动态 3D 卡片：▶ 按钮 / 导出态链接 → 弹出交互模型
  useEffect(() => {
    if (!editor) return
    const onOpen = (e: any) => {
      setDynPreviewUrl(String(e?.detail?.url || e?.url || ''))
      setDynPreviewTitle(String(e?.detail?.title || e?.title || '动态 3D 演示'))
    }
    const onClickAny = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement | null
      const link = t?.closest?.('[data-open-3d="1"]') as HTMLElement | null
      if (!link) return
      ev.preventDefault()
      setDynPreviewUrl(link.getAttribute('href') || '')
      setDynPreviewTitle('动态 3D 演示')
    }
    ;(editor as any).on('open-3d-preview', onOpen)
    document.addEventListener('click', onClickAny)
    return () => {
      ;(editor as any).off('open-3d-preview', onOpen)
      document.removeEventListener('click', onClickAny)
    }
  }, [editor])

  // 打开时优先从后端恢复（换台电脑也能继续）
  useEffect(() => {
    if (!editor) return
    const urlId = new URLSearchParams(window.location.search).get('id') || ''
    const id = urlId || localStorage.getItem('huaqi.handout.lastDocId') || ''
    if (!id) { readyRef.current = true; return }
    let alive = true
    ;(async () => {
      try {
        const r = await api(`/${id}`)
        if (!alive || !r?.success || !r.document) return
        const doc = r.document
        setDocId(doc.id)
        setTitle(doc.title || '未命名讲义')
        setTemplate(doc.template === 'exam' ? 'exam' : 'handout')
        if (doc.blocks_json && Array.isArray(doc.blocks_json?.content) && doc.blocks_json.content.length) {
          // 统一经数据契约适配器消费：校验图片 src / 公式 latex，结构断层即时告警
          const adapted = DataSchemaAdapter.fromTiptap(doc.blocks_json, `handout:${doc.id}`)
          editor.commands.setContent(adapted.doc, false)
        } else if (doc.blocks_html) {
          editor.commands.setContent(doc.blocks_html, false)
        }
        setBaseUpdatedAt(doc.updated_at || '')
        baseRef.current = doc.updated_at || ''
        setSavedAt(new Date(doc.updated_at).toLocaleTimeString('zh-CN', { hour12: false }))
        localStorage.setItem('huaqi.handout.lastDocId', doc.id)
        readyRef.current = true
      } catch { /* 离线时静默失败 */ } finally {
        if (alive) readyRef.current = true
      }
    })()
    return () => { alive = false }
  }, [editor, api])

  // 保存到后端（草稿态，不动 version）
  const persist = useCallback(async () => {
    if (!editor || !readyRef.current) return
    if (savingRef.current) { pendingRef.current = true; return }
    savingRef.current = true
    setSaving(true)
    try {
      const payload = {
        title,
        template,
        blocks_json: editor.getJSON(),
        blocks_html: editor.getHTML(),
        source_question_ids: sourceIdsRef.current,
        expectedUpdatedAt: baseRef.current || undefined,
      }
      if (!docId) {
        const r = await api('', { method: 'POST', body: JSON.stringify(payload) })
        if (r?.success && r.document) {
          setDocId(r.document.id)
          setBaseUpdatedAt(r.document.updated_at || '')
          baseRef.current = r.document.updated_at || ''
          localStorage.setItem('huaqi.handout.lastDocId', r.document.id)
        }
      } else {
        const r = await api(`/${docId}`, { method: 'PATCH', body: JSON.stringify(payload) })
        if (r?.success && r.document?.updated_at) {
          setBaseUpdatedAt(r.document.updated_at)
          baseRef.current = r.document.updated_at
        }
      }
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
      setError('')  // 保存成功后清掉历史错误提示（否则残留的红框会误导老师）
    } catch (e: any) {
      if (e?.code === 'CONFLICT') {
        setError('文档已在其他地方更新，请刷新页面后再编辑（避免覆盖别人的修改）')
      }
      /* 网络异常时保留本地态 */
    } finally {
      savingRef.current = false
      setSaving(false)
      // 保存期间又有改动 → 补一次，避免最后一次修改丢失
      if (pendingRef.current) {
        pendingRef.current = false
        setTimeout(() => { void persist() }, 60)
      }
    }
  }, [editor, api, docId, title, template])

  // 统一防抖保存：编辑器 update / 标题 / 模板都会触发
  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => { void persist() }, 900)
  }, [persist])

  useEffect(() => {
    if (!editor) return
    const onUpdate = () => scheduleSave()
    editor.on('update', onUpdate)
    return () => {
      editor.off('update', onUpdate)
      if (saveTimer.current) window.clearTimeout(saveTimer.current)
    }
  }, [editor, scheduleSave])

  // 标题 / 模板变更也要落库（否则只改标题不建文档）
  useEffect(() => {
    if (!readyRef.current) return
    scheduleSave()
  }, [title, template, scheduleSave])

  // 双击公式节点 → 打开 MathLive 键盘
  useEffect(() => {
    if (!editor) return
    const onMathEdit = (payload: any) => {
      setMathLatex(payload?.latex || '')
      setMathBlock(!!payload?.block)
      setMathPos(typeof payload?.pos === 'number' ? payload.pos : null)
      setMathOpen(true)
    }
    editor.on('math-edit', onMathEdit)
    return () => { editor.off('math-edit', onMathEdit) }
  }, [editor])

  // 双击带 XML 的图片 → 重新打开画板继续改
  useEffect(() => {
    if (!editor) return
    let cleanup = () => { /* noop */ }
    let timer: number | undefined

    const bind = () => {
      // editor.view 在 mount 前访问会抛 "The editor view is not available"，必须容错重试
      let dom: HTMLElement | null = null
      try { dom = editor.view?.dom || null } catch { dom = null }
      if (!dom) return false

      const onDbl = (e: MouseEvent) => {
        const el = (e.target as HTMLElement)?.closest?.('img[data-ggb-xml-b64]') as HTMLImageElement | null
        if (!el) return
        const b64 = el.getAttribute('data-ggb-xml-b64') || ''
        setGgbXml(decodeXml(b64))
        try {
          const pos = editor.view.posAtDOM(el, 0)
          setGgbPos(typeof pos === 'number' ? pos : null)
        } catch { setGgbPos(null) }
        setGgbOpen(true)
      }
      dom.addEventListener('dblclick', onDbl)
      cleanup = () => { try { dom!.removeEventListener('dblclick', onDbl) } catch { /* ignore */ } }
      return true
    }

    if (!bind()) timer = window.setTimeout(bind, 400)
    return () => {
      if (timer) window.clearTimeout(timer)
      cleanup()
    }
  }, [editor])

  const insertQuestions = (list: PickedQuestion[]) => {
    if (!editor || !list.length) return
    const esc = (v: string) => String(v || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // LaTeX → 公式节点（$$ 先处理，避免被单 $ 规则吃掉）
    const toMath = (html: string) => String(html || '')
      .replace(/\$\$([\s\S]+?)\$\$/g, (_m, l) => `<span data-math="${esc(l.trim())}" data-math-block="1"></span>`)
      .replace(/\$([^$\n]+?)\$/g, (_m, l) => `<span data-math="${esc(l.trim())}" data-math-block="0"></span>`)

    const parts: string[] = []
    for (const q of list) {
      let html = `<p data-src-qid="${esc(q.id)}">${toMath(q.content || '')}</p>`
      const opts: any = q.options
      if (Array.isArray(opts) && opts.length) {
        const optTxt = opts.map((o: any, i: number) => {
          const label = o?.label || String.fromCharCode(65 + i)
          const text = typeof o === 'string' ? o : (o?.content || o?.text || '')
          return `${label}. ${toMath(text)}`
        })
        html += `<p>${optTxt.join('　　')}</p>`
      }
      if (q.analysis) html += `<blockquote><p>${toMath(q.analysis)}</p></blockquote>`
      parts.push(html)
      if (q.id && !sourceIdsRef.current.includes(q.id)) {
        sourceIdsRef.current = [...sourceIdsRef.current, q.id].slice(0, 500)
      }
    }
    editor.chain().focus().insertContent(parts.join('')).run()
  }

  const insertFigure = () => {
    setGgbXml('')
    setGgbPos(null)
    setGgbOpen(true)
  }

  const saveFigure = (r: { png: string; xml: string }) => {
    if (!editor) return
    const attrs = { src: r.png.startsWith('data:') ? r.png : `data:image/png;base64,${r.png}`, ggbXml: r.xml || null }
    if (ggbPos != null) {
      const { state, view } = editor
      view.dispatch(state.tr.setNodeMarkup(ggbPos, undefined, { ...state.doc.nodeAt(ggbPos)?.attrs, ...attrs }))
    } else {
      editor.chain().focus().insertContent({ type: 'image', attrs }).run()
    }
  }

  const insertMath = () => {
    setMathLatex('')
    setMathBlock(false)
    setMathPos(null)
    setMathOpen(true)
  }

  const insertAnalysis = () => {
    if (!editor) return
    editor.chain().focus().insertContent('<blockquote><p></p></blockquote>').run()
  }

  const openDynamic3D = () => {
    let picked = ''
    if (editor) {
      const { from, to, empty } = editor.state.selection
      if (!empty) picked = editor.state.doc.textBetween(from, to, ' ').slice(0, 1200)
    }
    setDynInitial(picked)
    setDynOpen(true)
  }

  const insertDynamic3D = (payload: any) => {
    if (!editor) return
    editor.chain().focus().insertContent({
      type: 'dynamic3DCard',
      attrs: { payload: encodePayload(payload) },
    }).run()
    setDynOpen(false)
    setToast('已插入动态 3D 卡片：讲义导出时会带入三关键帧与演示说明')
  }

  /** 沉淀为教师私有数据资产：question=选中题，paper=整份卷子 */
  const savePrivateItem = async (kind: 'question' | 'paper') => {
    if (!editor) return
    setResourceSaving(kind)
    setToast('')
    try {
      let html = ''
      let questions: any[] = []
      let sourceQid: string | null = null
      let itemTitle = title || '未命名资源'

      if (kind === 'question') {
        const { from, to } = editor.state.selection
        if (from === to) {
          setToast('请先在文档中选中一道题，再点「存为私有题」')
          setResourceSaving('')
          return
        }
        const slice = editor.state.doc.slice(from, to)
        const wrap = document.createElement('div')
        wrap.appendChild(DOMSerializer.fromSchema(editor.schema).serializeFragment(slice.content))
        html = wrap.innerHTML
        sourceQid = html.match(/data-src-qid="([^"]+)"/)?.[1] || null
        itemTitle = html.replace(/<[^>]+>/g, ' ').trim().slice(0, 30) || '未命名私有题'
        questions = [{ id: sourceQid || `local-${Date.now()}`, content: html }]
      } else {
        html = editor.getHTML()
        const div = document.createElement('div')
        div.innerHTML = html
        questions = Array.from(div.querySelectorAll('p'))
          .map((p, i) => ({ id: `p-${i}`, content: (p.textContent || '').trim().slice(0, 1200) }))
          .filter((q) => q.content.length > 4)
          .slice(0, 100)
      }

      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/teacher/private-items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          kind, title: itemTitle, content_html: html, questions,
          source_qid: sourceQid, meta: { from: 'handout-studio', doc_id: docId || null, template },
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || j?.success === false) throw new Error(j?.message || '保存失败')
      setToast(kind === 'question' ? '已存入「我的资源 · 私有题」' : `整份卷子已存入资源库（${questions.length} 题），可去「我的资源」分发给学生`)
    } catch (e: any) {
      setToast(e?.message || '保存失败，请稍后重试')
    } finally {
      setResourceSaving('')
    }
  }

  const applyMath = (latex: string, block: boolean) => {
    if (!editor) return
    if (mathPos != null) {
      // 编辑已有节点
      const { state, view } = editor
      view.dispatch(
        state.tr.setNodeMarkup(mathPos, undefined, { latex }).setMeta('addToHistory', true),
      )
    } else if (latex) {
      editor.chain().focus().insertContent({
        type: block ? 'mathBlock' : 'mathInline',
        attrs: { latex },
      }).run()
    }
    setMathOpen(false)
  }

  const publish = async () => {
    if (!editor) return
    setPublishing(true)
    setError('')
    try {
      await persist()
      const targetId = docId || localStorage.getItem('huaqi.handout.lastDocId') || ''
      if (!targetId) throw new Error('请先保存草稿')
      const r = await api(`/${targetId}/publish`, { method: 'POST' })
      if (!r?.success) throw new Error(r?.message || '发布失败')
      setDocId(targetId)
      setSavedAt(`已发布 v${r.document?.version ?? '?'}`)
    } catch (e: any) {
      setError(e?.message || '发布失败')
    } finally {
      setPublishing(false)
    }
  }

  const exportPdf = async () => {
    if (!editor) return
    setExporting(true)
    setError('')
    try {
      const token = localStorage.getItem('huaqi.auth.token') || ''
      const res = await fetch('/api/teacher/handout-studio/pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        // data-math 里的 > < & 必须转义，否则后端解析标签时会提前闭合（f'(x)>0 会变成 0" > x）
        body: JSON.stringify({
          html: editor.getHTML().replace(/data-math="([^"]*)"/g, (_m, v) =>
            `data-math="${String(v)
              .replace(/&/g, '&amp;').replace(/</g, '&lt;')
              .replace(/>/g, '&gt;').replace(/"/g, '&quot;')}"`),
          title,
          template,
        }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j?.message || `导出失败（${res.status}）`)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${title || '讲义'}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e: any) {
      setError(e?.message || '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const templateLabel = useMemo(
    () => (template === 'handout' ? '教辅讲义（蓝线 + 解析灰底）' : '纯打印试卷（密封线 + 紧凑）'),
    [template],
  )

  return (
    <div className="min-h-screen bg-slate-100">
      <style dangerouslySetInnerHTML={{ __html: EDITOR_CSS }} />

      {/* 顶栏 */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1520px] items-center gap-3 px-4 py-2.5">
          <NotificationBell align="left" />
          <div className="flex items-center gap-2">
            <Icon d={ICONS.book} className="h-5 w-5 text-blue-600" />
            <span className="text-[15px] font-semibold text-slate-800">教辅排版工作台</span>
            <a href="/teacher/handouts" className="ml-2 text-[12px] text-slate-500 hover:text-blue-600">我的讲义</a>
            <a href="/teacher/my-resources" className="text-[12px] text-slate-500 hover:text-blue-600">我的资源</a>
          </div>

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-[300px] shrink-0 rounded-md border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-blue-400"
            placeholder="讲义标题"
          />

          <div className="ml-auto flex items-center gap-2">
            <span className="hidden text-xs text-slate-500 md:inline">
              {savedAt ? `草稿已保存 ${savedAt}` : '未保存'}
            </span>
            <button
              onClick={insertMath}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] whitespace-nowrap text-slate-700 hover:bg-slate-50"
              title="插入公式（也可双击已有公式编辑）"
            >
              <Icon d={ICONS.sigma} />
              公式
            </button>
            <button
              onClick={() => setQOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] whitespace-nowrap text-slate-700 hover:bg-slate-50"
              title="从题库搜索并插入题目"
            >
              <Icon d={ICONS.search} />
              题库选题
            </button>
            <button
              onClick={insertFigure}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] whitespace-nowrap text-slate-700 hover:bg-slate-50"
              title="打开几何画板作图"
            >
              <Icon d={ICONS.shape} />
              插入图形
            </button>
            <button
              onClick={openDynamic3D}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[13px] whitespace-nowrap text-violet-700 hover:bg-violet-100"
              title="Agent 生成动态 3D 演示（翻折 / 动点 / 旋转 / 轨迹）"
            >
              <Icon d={ICONS.cube3d} />
              插入动态 3D 演示
            </button>
            <button
              onClick={insertAnalysis}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] whitespace-nowrap text-slate-700 hover:bg-slate-50"
              title="插入带灰底的解析区块"
            >
              <Icon d={ICONS.plus} />
              解析块
            </button>
            <button
              onClick={() => void savePrivateItem('question')}
              disabled={!!resourceSaving}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[13px] whitespace-nowrap text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
              title="选中一道题后存入我的私有题（仅自己可见）"
            >
              <Icon d={ICONS.save} />
              {resourceSaving === 'question' ? '存入中…' : '存私有题'}
            </button>
            <button
              onClick={() => void savePrivateItem('paper')}
              disabled={!!resourceSaving}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[13px] whitespace-nowrap text-blue-700 hover:bg-blue-100 disabled:opacity-60"
              title="把整份讲义/卷子存入我的资源，之后可分发给学生"
            >
              <Icon d={ICONS.file} />
              {resourceSaving === 'paper' ? '存入中…' : '存资源库'}
            </button>
            <button
              onClick={() => { void persist() }}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <Icon d={ICONS.save} />
              {saving ? '保存中…' : '保存草稿'}
            </button>
            <button
              onClick={publish}
              disabled={publishing}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60"
              title="封存为一个正式版本，保留历史"
            >
              {publishing ? '发布中…' : '发布讲义'}
            </button>
            <button
              onClick={exportPdf}
              disabled={exporting}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {exporting ? <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <Icon d={ICONS.download} />}
              {exporting ? '渲染中…' : '导出 PDF'}
            </button>
          </div>
        </div>
      </header>

      {toast && (
        <div className="mx-auto mt-3 max-w-[1400px] px-6">
          <div className="rounded-md border border-blue-200 bg-blue-50 px-4 py-2.5 text-[13px] text-blue-800">
            {toast}
            <button onClick={() => setToast('')} className="ml-3 text-blue-500 hover:text-blue-700">关闭</button>
          </div>
        </div>
      )}

      <div className="mx-auto flex max-w-[1400px] gap-6 px-6 py-6">
        {/* 左栏：模板 */}
        <aside className="w-[240px] shrink-0">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">版式模板</div>
            <button
              onClick={() => setTemplate('handout')}
              className={`mb-2 flex w-full items-start gap-2 rounded-md border p-3 text-left transition ${
                template === 'handout'
                  ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-200'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <Icon d={ICONS.book} className="mt-0.5 h-4 w-4 text-blue-600" />
              <span>
                <span className="block text-sm font-medium text-slate-800">教辅讲义</span>
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
                  蓝线分割 · 解析灰底 · 行距舒适
                </span>
              </span>
            </button>
            <button
              onClick={() => setTemplate('exam')}
              className={`flex w-full items-start gap-2 rounded-md border p-3 text-left transition ${
                template === 'exam'
                  ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-200'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <Icon d={ICONS.file} className="mt-0.5 h-4 w-4 text-slate-600" />
              <span>
                <span className="block text-sm font-medium text-slate-800">纯打印试卷</span>
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
                  密封线 · 考生信息 · 题距紧凑
                </span>
              </span>
            </button>
          </div>

          <div className="mt-4 rounded-lg border border-slate-200 bg-white p-4 text-[12px] leading-6 text-slate-600">
            <div className="mb-2 font-semibold text-slate-700">编辑提示</div>
            <p>· 直接点击文字即可修改</p>
            <p>· 用「引用块」表示解析区（导出后呈灰底）</p>
            <p className="mt-2 flex items-center gap-1 text-slate-500">
              <Icon d={ICONS.quote} className="h-3.5 w-3.5" /> 双击公式 / 带 XML 的图形可继续编辑
            </p>
            <p>· 选中题目「存私有题」，整份「存资源库」后可分发</p>
          </div>

          {error && (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-[12px] text-red-700">
              {error}
            </div>
          )}
        </aside>

        {/* 右栏：A4 纸张 */}
        <main className="flex-1">
          <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">
            <span className={`rounded px-1.5 py-0.5 ${template === 'handout' ? 'bg-blue-50 text-blue-600' : 'bg-slate-200 text-slate-600'}`}>
              {templateLabel}
            </span>
            <span>A4 · 210 × 297 mm</span>
          </div>

          <div className="mx-auto w-[210mm] max-w-full bg-white shadow-[0_2px_18px_rgba(15,23,42,0.10)]">
            <div className="px-[15mm] py-[16mm]">
              {template === 'exam' && (
                <>
                  <table className="mb-1 w-full border-collapse text-[11pt]">
                    <tbody>
                      <tr>
                        {['学校：', '姓名：', '班级：', '考号：'].map((t) => (
                          <td key={t} className="border-0 border-b border-slate-900 pb-1 pt-2 text-slate-800">
                            {t}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                  <p className="mb-5 mt-1 text-center text-[9pt] tracking-[2px] text-slate-500">
                    —————— 密 封 线 内 不 要 答 题 ——————
                  </p>
                </>
              )}
              <EditorContent editor={editor} />
            </div>
          </div>
        </main>
      </div>

      <QuestionPickerDialog
        open={qOpen}
        onClose={() => setQOpen(false)}
        onPick={insertQuestions}
      />

      <GGBBoardDialog
        open={ggbOpen}
        initialXml={ggbXml}
        onClose={() => setGgbOpen(false)}
        onSave={saveFigure}
      />

      <MathLiveDialog
        open={mathOpen}
        initialLatex={mathLatex}
        block={mathBlock}
        onClose={() => setMathOpen(false)}
        onApply={applyMath}
      />

      <Dynamic3DDialog
        open={dynOpen}
        initialText={dynInitial}
        onClose={() => setDynOpen(false)}
        onInsert={insertDynamic3D}
      />

      {dynPreviewUrl && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/70 p-5" onClick={() => setDynPreviewUrl('')}>
          <div className="w-full max-w-[980px] overflow-hidden rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <div className="text-[15px] font-semibold text-slate-800">{dynPreviewTitle} · 可交互 3D</div>
              <button onClick={() => setDynPreviewUrl('')} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="关闭预览">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <iframe src={dynPreviewUrl} title={dynPreviewTitle} className="h-[74vh] w-full border-0 bg-white"
              onLoad={(e) => stripGgbAlgebra(e.currentTarget)} />
          </div>
        </div>
      )}
    </div>
  )
}
