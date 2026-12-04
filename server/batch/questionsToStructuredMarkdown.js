/**
 * questionsToStructuredMarkdown.js
 * ------------------------------------------------------------------
 * 拆题结果（questions JSON）→ structuredPdf.js 所需的结构化 Markdown。
 *
 * 这是「纯净版原卷重构」管线的中间层：
 *   OCR/拆题 → questions JSON → [本模块] → Markdown → generateStructuredPaperPdf()
 *
 * 设计要点：
 * - 只输出题干 + 选项 + 公式 + 图形占位符，绝不把 AI 的 answer/analysis 污染进正文（除非显式要求）。
 * - 水印行在文本层再过滤一次（OCR 可能带出页眉页脚残留）。
 * - 题号按 question_number / sort_order 重排，避免 AI 乱序。
 * - {#{...}#} 这类平台暗标记视为噪声整行丢弃。
 */

/** 机构水印 / 平台暗标记（文本层兜底，不做像素级洗白） */
const NOISE_RE = /\{\#\{[\s\S]*?\}\#\}|学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|(?:下载|来源|来自)[:：]?\s*(?:www\.)?[a-z0-9.-]+\.(?:com|cn|net)/i

function cleanLine(line) {
  let s = String(line ?? '').trim()
  if (!s) return ''
  if (NOISE_RE.test(s)) return ''
  // 解析版原文残留：原卷绝不带入答案/解析段
  if (/^【(分析|详解|解析|解答|点睛|小问\d+详解|小问\d+答案)】/.test(s)) return ''
  // 页眉页脚残留：纯页码行、纯 URL 行
  if (/^\s*[-—–\s]*\d+\s*[-—–\s]*$/.test(s)) return ''
  // MathType 占位符保留（后续由公式引擎处理），但去掉空的
  if (/^【公式】$/.test(s)) return ''
  return s
}

/** 选项数组 → 标准化 A/B/C/D 行；兼容字符串数组与 {key,text} 对象 */
function normalizeOptions(options, q) {
  if (Array.isArray(q.options) && q.options.length) options = q.options
  if (!Array.isArray(options) || !options.length) return []
  const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  return options.map((o, i) => {
    if (o == null) return ''
    let key = keys[i] || String(i + 1)
    let text = ''
    if (typeof o === 'string') {
      const m = o.match(/^\s*([A-Ha-h])\s*[.．、:：]\s*([\s\S]*)$/)
      if (m) { key = m[1].toUpperCase(); text = m[2] } else text = o
    } else if (typeof o === 'object') {
      if (o.key) key = String(o.key).toUpperCase().replace(/[^A-H]/g, '') || key
      text = String(o.text ?? o.content ?? o.value ?? '')
    } else text = String(o)
    text = cleanLine(text)
    // 选项内换行压平，避免破坏 Grid
    text = text.replace(/\s*\n\s*/g, ' ').trim()
    return text ? `${key}. ${text}` : ''
  }).filter(Boolean)
}

function questionNumber(q, i) {
  const raw = q.question_number ?? q.number ?? q.sort_order ?? (i + 1)
  const m = String(raw).match(/\d+/)
  return m ? Number(m[0]) : i + 1
}

function sortedQuestions(questions) {
  return [...questions]
    .map((q, idx) => ({ q, idx, num: questionNumber(q, idx) }))
    .sort((a, b) => (a.num - b.num) || (a.idx - b.idx))
}

/**
 * @param {Array} questions 拆题结果
 * @param {{title?:string, includeAnswer?:boolean, includeAnalysis?:boolean, maxQuestions?:number}} opt
 * @returns {{markdown:string, stats:{input:number, output:number, removedNoise:number}}}
 */
export function questionsToStructuredMarkdown(questions, opt = {}) {
  const list = Array.isArray(questions) ? questions : []
  const max = Number(opt.maxQuestions) > 0 ? Number(opt.maxQuestions) : list.length
  const picked = sortedQuestions(list).slice(0, max)
  const out = []
  const answerLines = []
  let removedNoise = 0
  // 答案位置：after=每题后，end=卷尾集中，none=不输出。
  // ★ 兼容原卷重构：调用方显式传 includeAnswer:false 且未指定 answerPosition 时，
  //   必须保持「原卷绝不带答案」语义，否则干净卷会被答案污染。
  const answerPosition = ['after', 'end', 'none'].includes(opt.answerPosition)
    ? opt.answerPosition
    : (opt.includeAnswer === false ? 'none' : 'after')

  if (opt.title) {
    out.push(`# ${String(opt.title).slice(0, 80)}`, '')
  }

  picked.forEach(({ q }, i) => {
    if (!q || typeof q !== 'object') return
    const num = questionNumber(q, i)
    const rawContent = String(q.content ?? q.stem ?? q.title ?? '')
    const contentLines = rawContent.split(/\r?\n/).map((line) => {
      const cleaned = cleanLine(line)
      if (!cleaned && line.trim()) removedNoise++
      return cleaned
    }).filter(Boolean)
    if (!contentLines.length) return

    // 大题标题（「一、选择题」「二、填空题」等）单独成段，不塞进 qblock
    const first = contentLines[0]
    if (/^[一二三四五六七八九十]+\s*[、.．]\s*(选择题|填空题|解答题|计算题|证明题|应用题)/.test(first)) {
      out.push(`## ${first}`, '')
      contentLines.shift()
    }

    out.push(`${num}. ${contentLines.join('\n')}`)

    const options = normalizeOptions(q.options, q)
    if (options.length) out.push(...options)

    // 视频二维码占位符（由调用方生成 dataUrl 后作为 figures 传入 structuredPdf）
    if (typeof opt.qrFigureFor === 'function') {
      const figId = opt.qrFigureFor(q, i)
      if (figId) out.push('', `[[FIG:${figId}]]`)
    }
    out.push('')

    if (answerPosition === 'none') return
    const detail = []
    if (q.answer && String(q.answer).trim() && String(q.answer) !== '暂无') {
      detail.push(`答案：${String(q.answer).trim()}`)
    }
    if (opt.includeAnalysis && q.analysis && String(q.analysis).trim()) {
      const analysis = String(q.analysis).replace(/\r?\n/g, ' ').trim()
      detail.push(`解析：${analysis.slice(0, 1200)}`)
    }
    if (!detail.length) return
    const answerText = detail.join('  ')
    if (answerPosition === 'end') {
      answerLines.push(`${num}. ${answerText}`, '')
    } else {
      out.push(`> ${answerText}`, '')
    }
  })

  if (answerPosition === 'end' && answerLines.length) {
    out.push('## 参考答案与解析', '', ...answerLines)
  }

  return {
    markdown: out.join('\n').trim(),
    stats: { input: list.length, output: picked.length, removedNoise, answerPosition },
  }
}

export default questionsToStructuredMarkdown
