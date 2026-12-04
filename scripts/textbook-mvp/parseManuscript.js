/**
 * Step 1 · Markdown 手稿解析与清洗（零成本，纯本地规则）
 *
 * 输入：Markdown 字符串
 * 输出：{ meta, chapters:[{title, sections:[{title, blocks}]}], stats }
 *   block = { kind:'paragraph'|'heading', level, text, index }
 *
 * 设计目标：给 Step 2 的 AI 提供「已切好的语义段 + 标题层级锚点」，
 * 而不是让 AI 自己从一大坨文本里猜结构 —— 这一步做得越干净，AI 越准、越省钱。
 */

const CHAPTER_RE = /^#{1,2}\s+(.+)$/          // # / ## → 章
const SECTION_RE = /^#{3,4}\s+(.+)$/          // ### / #### → 节
const TOPIC_RE = /^#{5,6}\s+(.+)$/            // ##### / ###### → 专题

/** 清洗不可见字符 / BOM / 连续空行 / 行尾空格，保留公式里的 $ 与反斜杠 */
export function cleanText(raw) {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')     // 零宽字符
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从文件名/首个标题猜书名与学科年级 */
function guessMeta(text, fileName) {
  const firstHeading = (text.match(/^#\s+(.+)$/m) || [])[1] || ''
  const title = firstHeading || String(fileName || '未命名讲义').replace(/\.(md|txt)$/i, '')
  const grade = (text.match(/高三|高二|高一|九年级|八年级/) || ['未标注'])[0]
  const subject = (text.match(/数学|物理|化学|语文|英语|生物/) || ['数学'])[0]
  return { title, grade, subject, fileName: fileName || '' }
}

/**
 * 解析 Markdown 为带标题层级的语义段。
 * 关键：按标题行切块，块内空行不拆散（一个知识点/一道题通常是连续段落）。
 */
export function parseManuscript(raw, fileName = '') {
  const text = cleanText(raw)
  if (!text) return { meta: guessMeta('', fileName), chapters: [], stats: { chars: 0, blocks: 0 } }

  const meta = guessMeta(text, fileName)
  const chapters = []
  let chapter = null
  let section = null
  let buffer = []
  const blockIndex = { n: 0 }

  const flush = () => {
    const body = buffer.join('\n').trim()
    buffer = []
    if (!body) return
    // 修复：章标题后若没有 ### 节标题（如「## 课后练习」），
    // 段落不能被丢弃 —— 自动兜底建一个节，保证内容不丢。
    if (!section) ensureSection('正文')
    section.blocks.push({ kind: 'paragraph', index: blockIndex.n++, text: body })
  }
  const ensureChapter = (title = '导入内容') => {
    if (!chapter) {
      chapter = { title, sections: [] }
      chapters.push(chapter)
    }
  }
  const ensureSection = (title = '正文') => {
    ensureChapter()
    if (!section) {
      section = { title, blocks: [] }
      chapter.sections.push(section)
    }
  }

  for (const line of text.split('\n')) {
    const t = line.trim()
    const ch = t.match(CHAPTER_RE)
    const se = t.match(SECTION_RE)
    const tp = t.match(TOPIC_RE)

    if (ch) {
      flush()
      chapter = { title: ch[1].trim(), sections: [] }
      chapters.push(chapter)
      section = null
      continue
    }
    if (se) {
      flush()
      ensureChapter()
      section = { title: se[1].trim(), blocks: [] }
      chapter.sections.push(section)
      continue
    }
    if (tp) {
      flush()
      ensureSection()
      section.blocks.push({ kind: 'heading', index: blockIndex.n++, text: tp[1].trim() })
      continue
    }
    // 一级标题 # 已在 guessMeta 里作为书名，正文里再次出现则忽略（防重复）
    if (/^#\s+/.test(t)) continue
    buffer.push(line)
  }
  flush()

  if (!chapters.length && text) {
    chapters.push({ title: '导入内容', sections: [{ title: '正文', blocks: [] }] })
    chapters[0].sections[0].blocks = [{ kind: 'paragraph', index: 0, text }]
  }

  const stats = {
    chars: text.length,
    blocks: chapters.reduce((n, c) => n + c.sections.reduce((m, s) => m + s.blocks.length, 0), 0),
    chapters: chapters.length,
  }
  return { meta, chapters, stats }
}

/** 把解析结果拍平成发给 AI 的文本（带结构锚点），并做超长截断保护 */
export function toAiOutline(parsed, maxChars = 60000) {
  const lines = []
  for (const c of parsed.chapters) {
    lines.push(`# ${c.title}`)
    for (const s of c.sections) {
      lines.push(`## ${s.title}`)
      for (const b of s.blocks) {
        if (b.kind === 'heading') lines.push(`### ${b.text}`)
        else lines.push(b.text)
      }
      lines.push('')
    }
  }
  const full = lines.join('\n')
  if (full.length <= maxChars) return { text: full, truncated: false }
  return { text: full.slice(0, maxChars) + '\n\n…（内容过长已截断，请仅结构化已提供部分）', truncated: true }
}
