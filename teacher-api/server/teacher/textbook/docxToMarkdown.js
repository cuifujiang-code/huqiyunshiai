/**
 * DOCX → Markdown（教辅书工坊 Step 0）
 *
 * 复用现成能力：
 *   - bookPreprocessDocxBuffer：剔除水印/广告文本框，OMML 公式 → $...$ / $$...$$ LaTeX
 *   - mammoth.convertToHtml：DOCX → 语义化 HTML（保留 h1~h6 / p / ul / ol / table）
 *   - 自研 htmlToMarkdown：HTML → parseManuscript 能识别的标题层级 Markdown
 *
 * 设计目标：让 Word 讲义与 MD 讲义走同一条下游管线（parseManuscript → AI 结构化）。
 */

import mammoth from 'mammoth'
import { bookPreprocessDocxBuffer } from '../bookDocxPreprocess.js'

/** HTML 实体解码（mammoth 输出已基本解码，这里兜底常见残留） */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 极简 HTML → Markdown：只保留标题/段落/列表/表格，公式文本原样透传 */
function htmlToMarkdown(html) {
  let out = ''
  // 按块级标签切分，保留标签本身供后续判断
  const tokens = html.match(/<(h[1-6]|p|li|tr|table|thead|tbody|br|div)(?:\s[^>]*)?>[\s\S]*?<\/\1>|<br\s*\/?>/gi) || []
  for (const token of tokens) {
    const m = token.match(/^<(h[1-6]|p|li|tr|table|thead|tbody|br|div)(?:\s[^>]*)?>/i)
    if (!m) continue
    const tag = m[1].toLowerCase()
    // 取标签之间的纯内容（去内部标签，保留文本与 $公式$）
    let inner = token.replace(/^<[^>]+>/, '').replace(/<\/[^>]+>$/, '')
    inner = inner.replace(/<br\s*\/?>/gi, '\n')
    inner = inner.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**')
    inner = inner.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*')
    inner = inner.replace(/<[^>]+>/g, '') // 去掉剩余标签
    inner = decodeEntities(inner).replace(/[ \t]+/g, ' ').trim()
    if (!inner) continue

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1])
      out += `${'#'.repeat(level)} ${inner}\n\n`
    } else if (tag === 'li') {
      out += `- ${inner}\n`
    } else if (tag === 'tr') {
      const cells = [...token.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
        .map((c) => decodeEntities(c[1].replace(/<[^>]+>/g, '')).trim())
      out += `| ${cells.join(' | ')} |\n`
    } else if (tag === 'br') {
      out += '\n'
    } else {
      out += `${inner}\n\n`
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * DOCX Buffer → Markdown
 * @param {Buffer} buffer
 * @param {{fileName?: string}} opts
 * @returns {Promise<{ markdown: string, stats: { watermarksRemoved, ommlConverted, chars } }>}
 */
export async function docxBufferToMarkdown(buffer, opts = {}) {
  if (!buffer?.length) throw new Error('Word 文件为空')

  // Step 0a: 清洗 + OMML → LaTeX（失败不阻断，返回原 buffer）
  const { buffer: cleaned, stats } = await bookPreprocessDocxBuffer(buffer)

  // Step 0b: mammoth → HTML
  const result = await mammoth.convertToHtml(
    { buffer: cleaned },
    {
      styleMap: [
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
        "p[style-name='Heading 4'] => h4:fresh",
        "p[style-name='标题 1'] => h1:fresh",
        "p[style-name='标题 2'] => h2:fresh",
        "p[style-name='标题 3'] => h3:fresh",
      ],
    },
  )
  const html = result.value || ''
  if (!html.trim()) throw new Error('Word 文件未提取到正文内容（可能是图片型文档，请先 OCR）')

  const markdown = htmlToMarkdown(html)
  return {
    markdown,
    stats: { ...stats, chars: markdown.length },
  }
}
