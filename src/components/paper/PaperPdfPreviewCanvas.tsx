import { useEffect, useRef, useState, useCallback } from 'react'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'

/**
 * PDF 原生渲染预览（pdf.js → canvas）
 *
 * 与「先转 PNG 再贴 img」相比：
 *   - 矢量清晰，放大不糊（公式、几何图都能看清）
 *   - 逐页按需渲染，不占大量内存（大试卷也能秒开）
 *   - 与学科网/zxxk 的原件预览体验一致
 */
import { preparePdfWorker } from '../../utils/pdfTools'

// 固定路径的 worker（见 pdfTools.ts 注释：带 hash 会在发版时失效）
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs'

interface Props {
  /** blob: URL 或远程 PDF 地址 */
  src: string
  className?: string
}

interface PageState {
  pageNumber: number
  /** canvas 已挂载，等待渲染 */
  ready: boolean
}

export default function PaperPdfPreviewCanvas({ src, className = '' }: Props) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [totalPages, setTotalPages] = useState(0)
  const [visiblePages, setVisiblePages] = useState<number[]>([])
  const [scale, setScale] = useState(1)
  const canvasRefs = useRef(new Map<number, HTMLCanvasElement>())
  const docRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null)
  const renderTasks = useRef(new Map<number, { cancelled: boolean }>())

  /** 渲染单页到 canvas */
  const renderPage = useCallback(async (pageNumber: number, currentScale: number) => {
    const canvas = canvasRefs.current.get(pageNumber)
    const doc = docRef.current
    if (!canvas || !doc) return
    try {
      const page = await doc.getPage(pageNumber)
      const viewport = page.getViewport({ scale: currentScale })
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const outputScale = dpr * currentScale

      canvas.width = Math.floor(viewport.width * outputScale)
      canvas.height = Math.floor(viewport.height * outputScale)
      canvas.style.width = `${Math.floor(viewport.width)}px`
      canvas.style.height = `${Math.floor(viewport.height)}px`

      const context = canvas.getContext('2d', { alpha: false })
      if (!context) return
      const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined
      // 运行时使用 pdfjs legacy v3（接受 canvasContext），但类型定义来自 v4（要求 canvas）。
      // 二者仅类型签名不同，运行时参数正确，此处断言绕过类型检查、不改行为。
      await (page.render as any)({ canvasContext: context, viewport, transform }).promise
    } catch (e) {
      // 页面取消渲染属正常（缩放/卸载）
      if (e instanceof Error && /cancel/i.test(e.message)) return
      console.warn('[PaperPdfPreviewCanvas] 第', pageNumber, '页渲染失败', e)
    }
  }, [])

  /** 加载文档 */
  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()

    async function load() {
      setLoading(true)
      setError('')
      setTotalPages(0)
      setVisiblePages([])
      canvasRefs.current.clear()
      renderTasks.current.clear()

      try {
        const res = await fetch(src, { signal: controller.signal })
        if (!res.ok) throw new Error('无法加载 PDF')
        const buf = await res.arrayBuffer()
        // worker 不可达时自动回退 CDN，避免整份 PDF 打不开
        await preparePdfWorker()
        const task = pdfjsLib.getDocument({ data: buf })
        const doc = await task.promise
        if (cancelled) {
          void (doc as any).destroy()
          return
        }
        docRef.current = doc
        setTotalPages(doc.numPages)
        // 首屏先渲染前 2 页，其余滚动到哪渲染到哪
        setVisiblePages(Array.from({ length: Math.min(2, doc.numPages) }, (_, i) => i + 1))
      } catch (e) {
        if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return
        setError(e instanceof Error ? e.message : 'PDF 解析失败')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()
    return () => {
      cancelled = true
      controller.abort()
      const doc = docRef.current
      docRef.current = null
      if (doc) void (doc as any).destroy()
    }
  }, [src])

  /** 可见页变化 → 渲染 */
  useEffect(() => {
    if (!docRef.current) return
    for (const p of visiblePages) {
      void renderPage(p, scale)
    }
  }, [visiblePages, scale, renderPage])

  /** 缩放变化 → 重渲染已渲染页 */
  useEffect(() => {
    if (!docRef.current) return
    for (const p of visiblePages) {
      void renderPage(p, scale)
    }
  }, [scale])

  /** 滚动哨兵：进入视口就渲染该页 */
  const onIntersect = useCallback((pageNumber: number) => {
    setVisiblePages((prev) => (prev.includes(pageNumber) ? prev : [...prev, pageNumber]))
  }, [])

  if (loading) {
    return <div className={`text-[#4E5969] text-sm ${className}`}>正在渲染 PDF…</div>
  }

  if (error) {
    return (
      <div className={`text-center text-[#4E5969] ${className}`}>
        <p className="text-[#F53F3F]/90 mb-2">{error}</p>
        <p className="text-xs">请下载后本地查看</p>
      </div>
    )
  }

  return (
    <div className={`w-full ${className}`}>
      <div className="sticky top-0 z-10 mb-3 flex items-center justify-center gap-3 rounded bg-[#1E2233]/90 px-3 py-2 text-xs text-white backdrop-blur">
        <button
          type="button"
          onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(2))))}
          className="rounded px-2 py-1 hover:bg-white/15"
        >
          缩小
        </button>
        <span className="min-w-[52px] text-center">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          onClick={() => setScale((s) => Math.min(3, Number((s + 0.2).toFixed(2))))}
          className="rounded px-2 py-1 hover:bg-white/15"
        >
          放大
        </button>
        <span className="text-[#1D2129]/60">
          共 {totalPages} 页
        </span>
      </div>

      <div className="mx-auto max-w-4xl space-y-4 pb-6">
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNumber) => (
          <div key={pageNumber} className="relative">
            <canvas
              ref={(el) => {
                if (el) canvasRefs.current.set(pageNumber, el)
                else canvasRefs.current.delete(pageNumber)
              }}
              className="block w-full rounded border border-[#E5E6EB] bg-white shadow-sm"
            />
            {/* 滚动哨兵：进入视口时挂载 canvas 并触发渲染 */}
            <div
              className="absolute inset-0 h-px"
              aria-hidden
              ref={(el) => {
                if (!el) return
                const io = new IntersectionObserver(
                  (entries) => {
                    if (entries.some((e) => e.isIntersecting)) onIntersect(pageNumber)
                  },
                  { rootMargin: '400px 0px' },
                )
                io.observe(el)
              }}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
