import { useEffect, useMemo, useRef } from 'react'
import { renderLatexText } from './MathRenderer'

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface Props {
  text: string
  keyword?: string
  className?: string
  latexBlocks?: string[]
}

/**
 * 关键词高亮 + LaTeX/图片完整渲染（用于全文搜索命中展示）
 *
 * ★ 修复（2026-11-30）：旧实现先把原始文本按关键词 split，再把每个片段单独送进
 * MathRenderer。一旦关键词落在 $$...$$ 公式或 <img> 标签/base64 内部，公式和图片
 * 就会被从中间切断 → KaTeX 解析失败（源码裸奔）、img 标签残缺（图片消失）。
 * 新实现：先对整段文本一次性 renderLatexText 得到完整 HTML，再用 DOM TreeWalker
 * 只在「非公式、非图片」的纯文本节点上打高亮，绝不触碰 KaTeX/annotation/img 结构。
 */
export default function SearchHighlight({ text, keyword, className, latexBlocks }: Props) {
  const html = useMemo(
    () => renderLatexText(text == null ? '' : String(text), true, latexBlocks),
    [text, latexBlocks],
  )

  const containerRef = useRef<HTMLSpanElement>(null)
  const k = keyword?.trim()
  const safeHtml = useMemo(() => {
    if (!k) return html
    if (typeof window === 'undefined') return html
    const doc = new DOMParser().parseFromString(`<div data-sh-root>${html}</div>`, 'text/html')
    const root = doc.querySelector('[data-sh-root]')
    if (!root) return html

    // 跳过公式/图片/脚本内部，避免把高亮插进 KaTeX 结构或 base64
    const SKIP_TAGS = new Set(['ANNOTATION', 'MATH', 'SEMANTICS', 'MROW', 'MI', 'MN', 'MO', 'MS', 'MTEXT', 'SCRIPT', 'STYLE', 'IMG'])
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const targets: { node: Text; parts: string[]; hit: boolean }[] = []
    const re = new RegExp(`(${escapeRegExp(k)})`, 'gi')
    let node: Node | null
    while ((node = walker.nextNode())) {
      const parent = node.parentElement
      if (parent && (SKIP_TAGS.has(parent.tagName) || parent.closest('.katex, .book-formula-img, .question-figure'))) continue
      const val = node.nodeValue || ''
      if (!val.trim()) continue
      const parts = val.split(re)
      if (parts.length > 1) targets.push({ node: node as Text, parts, hit: true })
    }
    for (const t of targets) {
      const frag = doc.createDocumentFragment()
      for (let i = 0; i < t.parts.length; i += 1) {
        if (i % 2 === 1 && t.parts[i]) {
          const mark = doc.createElement('mark')
          mark.className = 'rounded bg-amber-400/35 px-0.5 text-inherit'
          mark.textContent = t.parts[i]
          frag.appendChild(mark)
        } else if (t.parts[i]) {
          frag.appendChild(doc.createTextNode(t.parts[i]))
        }
      }
      t.node.parentNode?.replaceChild(frag, t.node)
    }
    return root.innerHTML
  }, [html, k])

  // 与 MathRenderer 共用同一套图片混排分类，搜索高亮态也不退回大留白布局
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const classify = (img: HTMLImageElement) => {
      if (/book-formula-img|paper-docx-formula|book-wmf-pending/.test(img.className)) return
      img.classList.remove('q-fig-inline', 'q-fig-block')
      img.classList.add(img.naturalWidth > 0 && img.naturalWidth < 240 ? 'q-fig-inline' : 'q-fig-block')
    }
    const imgs = container.querySelectorAll<HTMLImageElement>('img')
    imgs.forEach((img) => {
      if (img.complete) classify(img)
      else img.addEventListener('load', () => classify(img), { once: true })
      // 图片懒加载时 complete 可能为 true 但 naturalWidth 仍为 0，延后补判一次
      setTimeout(() => classify(img), 500)
    })
  }, [safeHtml])

  return <span ref={containerRef} className={className} dangerouslySetInnerHTML={{ __html: safeHtml }} />
}
