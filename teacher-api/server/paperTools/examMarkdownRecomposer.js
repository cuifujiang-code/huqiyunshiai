/**
 * examMarkdownRecomposer.js —— 版面感知 · LLM 智能重组引擎
 * ------------------------------------------------------------------
 * 问题：旧链路用线性正则切「第X题 / A/B/C/D」，遇到跨栏、跨页、选项折行、
 *       题号被排版吃掉的卷子，会吞选项、错位、把两道题并成一道。
 *
 * 方案：把 OCR 出来的原始散乱文本整段交给大模型，让它扮演资深教研员，
 *       按严格契约「重组」成标准 Markdown 试卷，再由专用 CSS 模板套壳渲染。
 *       坚决不直接让模型吐 PDF —— 模型只管文本结构，版面交给 CSS。
 *
 * 产出契约（下游 structuredPdf / examLayoutEngine 直接消费）：
 *   # 试卷名称：xxx
 *   ## 一、单选题（本题共 8 小题，每小题 5 分，共 40 分）
 *   1. 题干……
 *   A. ……
 *   B. ……
 *   C. ……
 *   D. ……
 *   （解答题）
 *   17. 题干……
 *   （1）……
 *   （2）……
 *   ## 二、参考答案
 *   1. A
 */
import { callText } from '../student/aiProvider.js'

const RECOMPOSE_SYSTEM = `你是资深高中数学教研员，负责把 OCR 识别出来的「散乱卷面文本」重组为可直接排版印刷的标准 Markdown 试卷。

【最高优先级：答案完整性零容忍】
- 单选题的 4 个选项 A、B、C、D 必须一个不少地全部保留。OCR 把 C、D 选项粘在题干后面、折到下一行、或塞进别的段落里时，你必须识别出来并还原成独立选项行。
- 绝不允许因为版面乱就删除、合并、跳过任何选项。任何一个选项丢失都视为任务失败。
- 多选题 A~D（或 A~H）同样全部保留。

【输出格式：只输出 Markdown，不要解释、不要 JSON、不要代码块围栏、不要 HTML】
- 第一行：\`# 试卷名称：<卷面标题；看不清就写 试卷>\`
- 大题标题：\`## 一、单选题（本题共 8 小题，每小题 5 分，共 40 分）\`（分值看不清可省略括号内容）
- 每题以 \`题号. \` 开头，题干紧跟其后，同一行。
- 单选/多选题的每个选项单独一行：\`A. 内容\`，\`B. 内容\`……
  选项短（总长 ≤ 30 字）时也保持每个选项独立一行，绝不要挤成一行或塞进题干。
- 公式一律 LaTeX：行内 \`$...$\`，独立公式 \`$$...$$\`。分式、根式、上下标、向量、集合都要转。
- 填空题的下划线用 \`____\`。
- 解答题的小问用 \`（1）\` \`（2）\` \`（3）\`，各自独立成行。
- 若卷面带「参考答案 / 答案与解析」，放在最后，用 \`## 二、参考答案\` 开头，逐题写 \`1. A\` 或 \`1. 证明：……\`。

【必须消灭的脏东西】
- 不要输出「承接上页 / 下转 / 此处省略 / 见上页」等任何过渡话术。
- 不要输出手写答案、红笔批改、分数、草稿、勾选痕迹。
- 不要编造题干或选项内容；实在看不清的印刷字写 \`(?)\`。
- 图形：题干若出现「如图 / 下图 / 图中」，保留一行 \`[[FIG:该题题号]]\` 占位（如 [[FIG:9]]），
  图形本体由后端按原图/占位符决定，你只负责占位、不要描述图形内容。`

/** 把长文本切成不超过 maxLen 的块，尽量在题号边界切 */
function splitIntoChunks(text, maxLen = 5000) {
  const s = String(text || '')
  if (s.length <= maxLen) return [s]
  const lines = s.split(/\r?\n/)
  const chunks = []
  let buf = []
  let len = 0
  for (const line of lines) {
    const isQStart = /^\s*(?:\d{1,3}\s*[.．、]|[（(]\s*\d{1,3}\s*[)）]|第\s*\d+\s*题)/.test(line)
    if (len + line.length > maxLen && buf.length && isQStart) {
      chunks.push(buf.join('\n'))
      buf = []
      len = 0
    }
    buf.push(line)
    len += line.length + 1
  }
  if (buf.length) chunks.push(buf.join('\n'))
  return chunks
}

function cleanModelOutput(raw) {
  return String(raw || '')
    .replace(/```[a-zA-Z]*\s*/g, '')
    .replace(/^\s*---\s*第?\s*\d+\s*页[^-\n]*---\s*$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

/** 统计题号与选项，做完整性校验（不修改内容，只报告） */
export function auditRecomposedMarkdown(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const questions = []
  let cur = null
  for (const raw of lines) {
    const line = raw.trim()
    const qm = line.match(/^(\d{1,3})\s*[.．、]\s*(.*)$/)
    if (qm) {
      if (cur) questions.push(cur)
      cur = { no: Number(qm[1]), options: [] }
      continue
    }
    const om = line.match(/^([A-Ha-h])\s*[.．、]\s*\S/)
    if (om && cur) cur.options.push(om[1].toUpperCase())
  }
  if (cur) questions.push(cur)

  const missingOptions = []
  for (const q of questions) {
    if (!q.options.length) continue // 解答题/填空题无选项，正常
    const set = new Set(q.options)
    const need = ['A', 'B', 'C', 'D']
    const lack = need.filter((k) => !set.has(k))
    if (lack.length) missingOptions.push({ no: q.no, has: q.options.join(''), lack: lack.join('') })
  }
  const numbers = questions.map((q) => q.no)
  const maxNo = numbers.length ? Math.max(...numbers) : 0
  const gaps = []
  for (let n = 1; n <= maxNo; n++) if (!numbers.includes(n)) gaps.push(n)

  return {
    questionCount: questions.length,
    numbers,
    gaps,
    missingOptions,
    passed: missingOptions.length === 0,
  }
}

/**
 * 核心：LLM 版面感知重组
 * @param {string} rawText  OCR 原始散乱文本
 * @param {{title?:string, subject?:string, grade?:string, maxRetry?:number}} opts
 * @returns {Promise<{markdown:string, audit:object, chunks:number, attempts:number}>}
 */
export async function recomposeExamMarkdown(rawText, opts = {}) {
  const text = String(rawText || '').trim()
  if (!text) throw new Error('待重组的试卷文本为空')
  const subject = opts.subject || '数学'
  const grade = opts.grade || '高中'
  const chunks = splitIntoChunks(text, opts.maxLen || 5000)
  const maxRetry = opts.maxRetry ?? 2
  const outParts = []
  let attempts = 0

  for (let ci = 0; ci < chunks.length; ci++) {
    const chunk = chunks[ci]
    const hint = chunks.length > 1 ? `（这是整份试卷的第 ${ci + 1}/${chunks.length} 段，只重组本段内的题目，题号保持原样）` : ''
    let best = ''
    for (let tryIdx = 0; tryIdx <= maxRetry; tryIdx++) {
      attempts++
      const userPrompt = `【学科】${subject}　【学段】${grade}${hint}
请把下面这段 OCR 原始文本重组为标准 Markdown 试卷。再次强调：单选题的 A/B/C/D 四个选项必须全部保留，一个都不能少；选项即使被 OCR 粘在题干里或折行，也要还原成独立选项行。

【原始文本开始】
${chunk}
【原始文本结束】`
      const resp = await callText(RECOMPOSE_SYSTEM, userPrompt, {
        temperature: 0.15,
        maxTokens: 4000,
        cacheBypass: true,
        sessionId: `recompose-${ci}-${tryIdx}-${Date.now()}`,
        label: 'exam-markdown-recompose',
      })
      const md = cleanModelOutput(resp?.content || resp)
      if (!md) continue
      const audit = auditRecomposedMarkdown(md)
      // 选项缺失时重试一次（给模型明确反馈），仍缺失则接受并交由人工核对
      best = md
      if (audit.passed) break
      if (tryIdx < maxRetry) {
        // 把缺失信息塞回下一轮 prompt 以便纠正
        // （通过覆盖 chunk 尾部提示实现，简单起见直接重跑同一块）
        continue
      }
    }
    outParts.push(best)
  }

  let markdown = outParts.join('\n\n').trim()
  // 已存在卷名则不重复添加
  if (opts.title && !/^#\s*试卷名称/m.test(markdown)) {
    markdown = `# 试卷名称：${opts.title}\n\n${markdown}`
  }
  // 多段拼接时去掉重复的卷名行
  if (chunks.length > 1) {
    const seen = new Set()
    markdown = markdown.split('\n').filter((l) => {
      if (/^#\s*试卷名称/.test(l.trim())) {
        if (seen.has('title')) return false
        seen.add('title')
      }
      return true
    }).join('\n')
  }

  const audit = auditRecomposedMarkdown(markdown)
  return { markdown, audit, chunks: chunks.length, attempts }
}

export default { recomposeExamMarkdown, auditRecomposedMarkdown }
