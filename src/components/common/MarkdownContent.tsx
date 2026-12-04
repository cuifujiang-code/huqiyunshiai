import { useMemo } from 'react'
import MathRenderer from './MathRenderer'

/**
 * 通用 Markdown 渲染器
 *
 * 用途：渲染「试卷深度诊断报告」（Step1 单卷 / Step2 多卷对比）这类
 *      含多级标题 + 宽表格 + 行内公式的长文本。
 *
 * ⚠️ 多列表格不错位的关键（用户明确提过的问题）：
 *   1. 外层 overflow-x-auto —— 列多时横向滚动，绝不撑破页面
 *   2. table 加 min-w-[720px] —— 表格有最小宽度，列不会被压成竖排
 *   3. 表头 whitespace-nowrap —— 表头不折行
 *   4. 数据单元格 break-words —— 长文本正常换行，不溢出
 *   5. 每列 max-w —— 防止某一列内容过长把其他列挤没
 *   （旧实现只有 `w-full`，列一多就每列被压到极窄 → 内容一字一行）
 *
 * 支持：标题 / 表格 / 有序无序列表 / 引用 / 分隔线 / 段落 / $公式$ / **加粗**
 */

interface Props {
  content: string
  className?: string
}

/** 行内渲染：$公式$ 走 KaTeX，**加粗** 走 <strong>，裸露 Markdown 图片走防御性兜底 */
const INLINE_SPLIT_RE = /(\$[^$]+\$|!?\[(?:配图|图|图片|image|图\d+)\]\([^)\s]+\)?|\[(?:配图|图\d+|图片\d+)\]\s*:\s*\S+|\*\*[^*]+\*\*)/g

function renderInline(text: string, keyPrefix: string) {
  const parts = String(text ?? '').split(INLINE_SPLIT_RE)
  return parts.map((p, i) => {
    const key = `${keyPrefix}-${i}`
    if (p.startsWith('$') && p.endsWith('$') && p.length > 2) {
      return <MathRenderer key={key} text={p} displayMode={false} className="inline align-middle" />
    }
    // 防御性兜底：Markdown 图片语法交给 MathRenderer，转成 <img>，绝不暴露源码路径
    if (/^!?\[(?:配图|图|图片|image|图\d+)\]\([^)\s]+\)?$/.test(p) || /^\[(?:配图|图\d+|图片\d+)\]\s*:\s*\S+$/.test(p)) {
      return <MathRenderer key={key} text={p} className="inline" />
    }
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
      return (
        <strong key={key} className="font-semibold text-[#1D2129]">
          {p.slice(2, -2)}
        </strong>
      )
    }
    if (!p) return null
    return <span key={key}>{p}</span>
  })
}

/** 解析一行是否为表格行 */
function isTableRow(line: string) {
  return /^\s*\|.*\|\s*$/.test(line)
}
/** 解析一行是否为表格分隔行（|---|---|） */
function isSeparatorRow(line: string) {
  return /^\s*\|?[\s|:-]+\|?\s*$/.test(line) && line.includes('-')
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
}

export default function MarkdownContent({ content, className = '' }: Props) {
  const blocks = useMemo(() => {
    const lines = String(content ?? '').split('\n')
    const out: Array<{ type: string; data?: any; key: string }> = []
    let i = 0
    let key = 0

    while (i < lines.length) {
      const line = lines[i]
      const trimmed = line.trim()

      // 空行
      if (!trimmed) { i++; continue }

      // 表格：一行表头 + 一行分隔 + 若干数据行
      if (isTableRow(line) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
        const head = splitRow(line)
        i += 2
        const body: string[][] = []
        while (i < lines.length && isTableRow(lines[i])) {
          body.push(splitRow(lines[i]))
          i++
        }
        out.push({ type: 'table', data: { head, body }, key: `t${key++}` })
        continue
      }

      // 标题
      const h = trimmed.match(/^(#{1,6})\s+(.*)$/)
      if (h) {
        out.push({ type: 'heading', data: { level: h[1].length, text: h[2] }, key: `h${key++}` })
        i++
        continue
      }

      // 分隔线
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        out.push({ type: 'hr', key: `hr${key++}` })
        i++
        continue
      }

      // 引用块
      if (trimmed.startsWith('>')) {
        const buf: string[] = []
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          buf.push(lines[i].trim().replace(/^>\s?/, ''))
          i++
        }
        out.push({ type: 'quote', data: buf.join('\n'), key: `q${key++}` })
        continue
      }

      // 无序列表
      if (/^\s*[-*]\s+/.test(line)) {
        const items: string[] = []
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
          i++
        }
        out.push({ type: 'ul', data: items, key: `ul${key++}` })
        continue
      }

      // 有序列表
      if (/^\s*\d+[.、)]\s+/.test(line)) {
        const items: string[] = []
        while (i < lines.length && /^\s*\d+[.、)]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+[.、)]\s+/, ''))
          i++
        }
        out.push({ type: 'ol', data: items, key: `ol${key++}` })
        continue
      }

      // 段落（连续非空行合并）
      const para: string[] = []
      while (
        i < lines.length &&
        lines[i].trim() &&
        !isTableRow(lines[i]) &&
        !/^#{1,6}\s/.test(lines[i].trim()) &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+[.、)]\s+/.test(lines[i]) &&
        !lines[i].trim().startsWith('>')
      ) {
        para.push(lines[i].trim())
        i++
      }
      if (para.length) {
        out.push({ type: 'p', data: para.join('\n'), key: `p${key++}` })
      } else {
        i++
      }
    }
    return out
  }, [content])

  const headingStyle: Record<number, string> = {
    1: 'text-xl font-bold text-[#1D2129] mt-6 mb-3',
    2: 'text-lg font-semibold text-[#1D2129] mt-5 mb-2',
    3: 'text-base font-semibold text-[#00A870] mt-4 mb-2',
    4: 'text-sm font-semibold text-[#1D2129] mt-3 mb-1.5',
    5: 'text-sm font-medium text-[#4E5969] mt-2 mb-1',
    6: 'text-xs font-medium text-[#4E5969] mt-2 mb-1',
  }

  return (
    <div className={`text-sm leading-relaxed text-[#4E5969] ${className}`}>
      {blocks.map((b) => {
        switch (b.type) {
          case 'heading': {
            const lv = Math.min(6, Math.max(1, b.data.level))
            return (
              <p key={b.key} className={headingStyle[lv]}>
                {renderInline(b.data.text, b.key)}
              </p>
            )
          }
          case 'table': {
            const { head, body } = b.data
            // 列数越多，给表格越大最小宽度，保证「横向舒展」而非把列压成竖条。
            // 得分对比表这类 10~11 列的宽表会得到足够宽度，靠外层横向滚动查看。
            const colCount = Array.isArray(head) ? head.length : 0
            const minWidth = Math.max(640, colCount * 132)
            return (
              <div
                key={b.key}
                className="my-3 overflow-x-auto rounded-lg border border-[#E5E6EB]"
                style={{ WebkitOverflowScrolling: 'touch' }}
              >
                <table className="w-full border-collapse text-xs" style={{ minWidth }}>
                  <thead>
                    <tr className="bg-white/80">
                      {head.map((h: string, i: number) => (
                        <th
                          key={i}
                          className="whitespace-nowrap border-b border-[#E5E6EB] px-2.5 py-2 text-left font-medium text-[#4E5969]"
                        >
                          {renderInline(h, `${b.key}-h${i}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {body.map((row: string[], ri: number) => (
                      <tr key={ri} className={ri % 2 ? 'bg-white/40' : ''}>
                        {row.map((c, ci) => (
                          <td
                            key={ci}
                            className="max-w-[280px] break-words border-b border-[#E5E6EB]/60 px-2.5 py-1.5 align-top text-[#4E5969]"
                          >
                            {renderInline(c, `${b.key}-r${ri}c${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
          case 'ul':
            return (
              <ul key={b.key} className="my-2 list-disc space-y-1 pl-5">
                {b.data.map((it: string, i: number) => (
                  <li key={i}>{renderInline(it, `${b.key}-${i}`)}</li>
                ))}
              </ul>
            )
          case 'ol':
            return (
              <ol key={b.key} className="my-2 list-decimal space-y-1 pl-5">
                {b.data.map((it: string, i: number) => (
                  <li key={i}>{renderInline(it, `${b.key}-${i}`)}</li>
                ))}
              </ol>
            )
          case 'quote':
            return (
              <blockquote
                key={b.key}
                className="my-3 rounded-r border-l-2 border-blue-500/50 bg-blue-500/5 py-2 pl-3 text-xs text-[#4E5969]"
              >
                {renderInline(b.data, b.key)}
              </blockquote>
            )
          case 'hr':
            return <hr key={b.key} className="my-5 border-[#E5E6EB]" />
          default:
            return (
              <p key={b.key} className="my-2 whitespace-pre-line">
                {renderInline(b.data, b.key)}
              </p>
            )
        }
      })}
    </div>
  )
}
