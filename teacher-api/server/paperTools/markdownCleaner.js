/**
 * markdownCleaner.js —— 结构化试卷 Markdown 的「交稿前清洗」内核
 *
 * 供 structuredPaper.js（OCR 落库前）、structuredPdf.js（PDF 渲染前）、
 * imageToWord.js（Word 渲染前）共用，保证三条出口得到同一份干净稿：
 *   1. 题干查重：同一大题内题号重复强制合并；题干相似度 > 90% 判定为幻觉重复并 truncation/合并。
 *   2. 填空题标点：____ 后面自带的句号/顿号清掉。
 *   3. 选项规整：同一行的 A/B/C/D 拆成独立行并统一成 `A. xxx`，供下游 Grid 两列/四列排版。
 *
 * 注意：清洗只动印刷文本结构，不碰公式内容（公式先 token 化保护）。
 */

const FIG_TOKEN_RE = /\[\[FIG:([A-Za-z0-9_-]+)\]\]/g
const QUESTION_LINE_RE = /^\s*(\d+)\s*[.．、]\s*([\s\S]*)$/
const MATH_RE = /\$\$[\s\S]+?\$\$|\$[^$\n]+\$/g

/** 公式 token 化，避免标点/相似度清洗误伤 LaTeX */
function maskMath(text) {
  const store = []
  const masked = String(text || '').replace(MATH_RE, (m) => {
    const key = `\u0000MATH${store.length}\u0000`
    store.push(m)
    return key
  })
  return { masked, store }
}
function unmaskMath(text, store) {
  return String(text || '').replace(/\u0000MATH(\d+)\u0000/g, (_m, i) => store[Number(i)] || '')
}

/** 题干签名：去公式格式噪声、去标点空白，只留可比的中文/字母/数字/运算符号 */
function signature(text) {
  return String(text || '')
    .replace(FIG_TOKEN_RE, '')
    .replace(MATH_RE, (m) => m.replace(/[\\{}\s]/g, ''))
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9=+\-*/^<>()]/g, '')
    .toLowerCase()
}

function bigrams(s) {
  const m = new Map()
  for (let i = 0; i < s.length - 1; i++) {
    const k = s.slice(i, i + 2)
    m.set(k, (m.get(k) || 0) + 1)
  }
  return m
}

/** 中文友好的 Dice 相似度（bigram），0~1 */
export function textSimilarity(a, b) {
  const x = signature(a)
  const y = signature(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  const A = bigrams(x)
  const B = bigrams(y)
  let inter = 0
  let sa = 0
  for (const [k, v] of A) {
    sa += v
    if (B.has(k)) inter += Math.min(v, B.get(k))
  }
  let sb = 0
  for (const v of B.values()) sb += v
  return (2 * inter) / (sa + sb)
}

/** 合并两道题的行：逐行去重；调用方会先剥掉重复题号行 */
function mergeLines(a, b) {
  const seen = new Set()
  const out = []
  for (const line of [...a, ...b]) {
    const key = line.trim().replace(/\s+/g, ' ')
    if (!key) {
      if (out.length && out[out.length - 1].trim()) out.push(line)
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    out.push(line)
  }
  return out
}

function figureIds(text) {
  const ids = []
  let m
  const re = new RegExp(FIG_TOKEN_RE.source, 'g')
  while ((m = re.exec(String(text || '')))) ids.push(m[1])
  return ids
}

/**
 * ★ 题干查重：同一大题内
 *   - 题号重复 → 强制合并（跨页 OCR 最典型的「第 9 题出现两次」）
 *   - 不同题号但题干相似度 > 90% → 判定视觉模型幻觉重复，保留更完整的一道
 * @returns {{markdown:string, stats:{removed:number,merged:number}, removedFigureIds:string[]}}
 */
export function dedupeQuestions(markdown, { threshold = 0.9 } = {}) {
  const lines = String(markdown || '').split(/\r?\n/)
  const out = []
  const kept = [] // { number, body, norm, lines }
  const removedFigureIds = []
  const stats = { removed: 0, merged: 0 }
  let current = null
  let markerSeq = 0

  const flush = () => {
    if (!current) return
    const body = current.lines.join('\n')
    const norm = signature(body)
    current.body = body
    current.norm = norm
    const sameIndex = current.number
      ? kept.findIndex((k) => k.alive && k.number === current.number)
      : -1
    if (sameIndex >= 0) {
      // 同题号：剥掉第二次出现的题号行，只把选项/续行并入原题，避免「第 9 题出现两次」
      const first = current.lines[0] || ''
      const qm = first.match(QUESTION_LINE_RE)
      const extra = qm ? current.lines.slice(1) : current.lines
      const target = kept[sameIndex]
      target.lines = mergeLines(target.lines, extra)
      target.body = target.lines.join('\n')
      current.alive = false
      stats.merged++
      current = null
      return
    }
    const dupIndex = kept.findIndex((k) => k.alive && k.norm && norm && textSimilarity(body, k.body) > threshold)
    if (dupIndex >= 0) {
      const dup = kept[dupIndex]
      if (body.length > dup.body.length) {
        removedFigureIds.push(...figureIds(dup.body))
        dup.alive = false
      } else {
        removedFigureIds.push(...figureIds(body))
        current.alive = false
      }
      stats.removed++
    } else {
      kept.push(current)
    }
    current = null
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (/^#{1,3}\s/.test(line) || /^>/.test(line)) {
      flush()
      out.push(raw)
      continue
    }
    const qm = line.match(QUESTION_LINE_RE)
    if (qm) {
      flush()
      const marker = `@@QDUP_${markerSeq}@@`
      current = { number: qm[1], body: line, norm: signature(line), lines: [raw], marker, alive: true }
      out.push(marker)
      markerSeq++
      continue
    }
    if (current) current.lines.push(raw)
    else out.push(raw)
  }
  flush()

  const byMarker = new Map(kept.filter((k) => k.alive).map((k) => [k.marker, k.lines.join('\n')]))
  const clean = out
    .map((l) => (byMarker.has(l) ? byMarker.get(l) : (/^@@QDUP_\d+@@$/.test(l) ? '' : l)))
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
  return { markdown: clean, stats, removedFigureIds }
}

/** 填空题：____ 后面不再自带句号/顿号（含全角下划线与 LaTeX underline） */
export function cleanFillBlanks(text) {
  return String(text || '')
    .replace(/(_{2,}|＿{2,}|─{2,}|—{2,}|－{2,})\s*[。．.]/g, '$1')
    .replace(/(_{2,}|＿{2,}|─{2,}|—{2,}|－{2,})\s*[、，,；;](?=\s|$)/g, '$1')
    .replace(/\\underline\s*\{\s*\\quad\s*\}\s*[。．.]/g, '\\underline{\\quad}')
}

/**
 * 选项规整：把同一行里的 A/B/C/D 拆成独立行并统一成 `A. xxx`
 * 下游 PDF 用 Grid 均分 2/4 列；Word 靠 A/C 左列、B/D 右列缩进实现两列。
 */
export function normalizeOptionLines(text) {
  const { masked, store } = maskMath(text)
  const out = []
  for (const raw of String(masked || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) { out.push(raw); continue }
    // Markdown 表格行交给 Pandoc 解析成 Word 表格，不能被选项拆分器打散
    if (line.startsWith('|')) { out.push(raw); continue }
    const marks = []
    const re = /(^|\s)([A-Ha-h])\s*[.．、)）]\s*/g
    let m
    while ((m = re.exec(line))) {
      marks.push({
        start: m.index + m[0].indexOf(m[2]),
        key: m[2],
        contentStart: m.index + m[0].length,
      })
    }
    if (!marks.length) { out.push(raw); continue }
    if (marks.length === 1 && marks[0].start !== 0) { out.push(raw); continue }
    if (marks.length === 1) {
      out.push(`${marks[0].key}. ${line.slice(marks[0].contentStart).trim()}`.trim())
      continue
    }
    // 多个选项标记：前面的残余文字（如「则 f(x) 可能为」）单独保留成题干续行
    if (marks[0].start > 0) {
      const head = line.slice(0, marks[0].start).trim()
      if (head) out.push(head)
    }
    marks.forEach((mk, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].start : line.length
      const content = line.slice(mk.contentStart, end).trim()
      if (content) out.push(`${mk.key}. ${content}`)
    })
  }
  return unmaskMath(out.join('\n'), store)
}

/**
 * 统一入口
 * @returns {{markdown:string, stats:{removed:number,merged:number}, removedFigureIds:string[]}}
 */
export function normalizeExamMarkdown(text, { dedupe = true, threshold = 0.9 } = {}) {
  let s = cleanFillBlanks(String(text || ''))
  // ★ 2026-12-04：视觉 OCR 常输出 \( ... \) / \[ ... \]，KaTeX 不认这种定界符，
  //   会原样漏成源码。这里统一成 $...$ / $$...$$，属于确定性归一化。
  s = s
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, x) => `$${x}$`)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, x) => `$$${x}$$`)
  s = normalizeOptionLines(s)
  if (!dedupe) return { markdown: s, stats: { removed: 0, merged: 0 }, removedFigureIds: [] }
  // ★ 答案区不参与题干查重：卷尾解析常用「1. 答案：…」与卷面题号重复，
  //   若送进 dedupeQuestions 会被误判为「第 1 题出现两次」而合并丢失。
  const answerAt = s.search(/^##\s*(?:参考答案|答案与解析|答案|解析)(?:[与及].*)?\s*$/m)
  if (answerAt >= 0) {
    const main = s.slice(0, answerAt)
    const tail = s.slice(answerAt)
    const result = dedupeQuestions(main, { threshold })
    return {
      markdown: `${result.markdown.trimEnd()}\n\n${tail.trim()}`,
      stats: result.stats,
      removedFigureIds: result.removedFigureIds,
    }
  }
  const result = dedupeQuestions(s, { threshold })
  return { markdown: result.markdown, stats: result.stats, removedFigureIds: result.removedFigureIds }
}
