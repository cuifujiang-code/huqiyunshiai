import { useEffect, useState } from 'react'
import type { PaperItem } from '../../types/paper'
import { renderLatexInHtml } from '../common/MathRenderer'
import { sanitizeHtml } from '../../lib/sanitizeHtml'

interface Props {
  paper: PaperItem
  /** 当前登录用户 id，用于后端鉴权 */
  userId?: string
}

const API = '/api/papers'

/**
 * Word 试卷在线预览（服务端渲染）
 *
 * 旧实现在浏览器端用 mammoth + emf-converter 解析 MathType 公式，
 * 但 MathType 生成的是 WMF/EMF 光栅图，浏览器端转换经常失败，
 * 结果整篇公式变成一片「【公式】」占位。
 *
 * 现在改为服务端渲染：
 *   docx → mammoth → HTML
 *   公式优先：MathType OLE 的 MTEF 数据 → 结构化 LaTeX → KaTeX 重新排版
 *     （与学科网阅读器一致：公式重新排版、大小统一、可复制）
 *   降级：WMF/EMF → libwmf 转矢量 SVG
 *   → 前端再用 KaTeX 渲染正文里的 $...$
 */
export default function PaperDocxPreview({ paper, userId }: Props) {
  const [html, setHtml] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [formulaCount, setFormulaCount] = useState(0)
  const [latexCount, setLatexCount] = useState(0)
  const [svgCount, setSvgCount] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setHtml('')

    const url = `${API}/${paper.id}/docx-preview${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`
    fetch(url)
      .then(async (r) => {
        const data = await r.json()
        if (!r.ok || data.success === false) throw new Error(data.message || '文档解析失败')
        return data
      })
      .then((data) => {
        if (cancelled) return
        setFormulaCount(data.formulaCount ?? 0)
        setLatexCount(data.latexCount ?? 0)
        setSvgCount(data.svgCount ?? 0)
        // 服务端返回的公式已是 KaTeX 源码（$$...$$），这里统一渲染
        setHtml(renderLatexInHtml(data.html || '', true))
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : '文档解析失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [paper.id, paper.file_url, userId])

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-[#4E5969] text-sm">
        正在渲染 Word 文档…
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center text-[#4E5969]">
        <p className="text-[#F53F3F]/90 mb-2">{error}</p>
        <p className="text-xs">请下载后使用 Word 查看完整版式</p>
      </div>
    )
  }

  return (
    <div className="w-full">
      <div className="mx-auto max-w-4xl">
        <div
          className="paper-docx-preview bg-white text-black p-6 md:p-10 rounded text-[15px] leading-[1.9] shadow-sm"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }}
        />
        {formulaCount > 0 && (
          <p className="mt-3 text-center text-xs text-[#4E5969]">
            本卷含 {formulaCount} 个公式
            {latexCount > 0 && `，其中 ${latexCount} 个已用 LaTeX 重新排版`}
            {svgCount > 0 && `，${svgCount} 个以矢量图显示`}
          </p>
        )}
      </div>
    </div>
  )
}
