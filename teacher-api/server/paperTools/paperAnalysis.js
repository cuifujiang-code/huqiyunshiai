/**
 * paperAnalysis.js —— 试卷工具箱增值服务：逐题答案与解析
 *
 * 输入：结构化原卷 Markdown（题干 + LaTeX + 选项）
 * 输出：追加到卷末的「参考答案与解析」Markdown，公式沿用 LaTeX，
 *       PDF 交给 KaTeX、Word 交给 Pandoc/OMML，绝不输出裸源码。
 *
 * 商业约定：本模块只在服务端扣费成功后调用；失败必须向上抛错，由调用方原路退费。
 */
import { callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'
import { replaceDslBlocks, stripDslBlocks } from './dslRenderer.js'

const SYSTEM = `你是资深高中数学阅卷教师。根据题目写出标准答案与简洁解析。
严格只输出一个 JSON 对象，不要 Markdown 围栏、不要解释文字：
{
  "items": [
    { "no": 1, "answer": "最终答案，公式用 $...$", "analysis": "解题关键步骤，80~150字，公式用 $...$" }
  ]
}
要求：
1. items 数量必须与输入题目一一对应，no 使用输入题号，不得漏题。
2. 答案必须给出确定结果；选择题给出选项字母与简要理由，解答题给出关键推导。
3. 解析用中文，先思路后步骤，不写"略"、不写无意义套话。
4. 所有公式、分数、根号一律用 LaTeX：行内 $...$，独立公式 $$...$$。
5. 无法判断的题目，answer 写"无法确定"，analysis 写"请核对原题"，不要编造。
6. 【多解法配图 · 强制执行】写出多种解法（法一/法二/解法一/解法二/几何法/坐标法/向量法）时，
   只要该段解析出现「如图 / 见下图 / 辅助线 / 建立坐标系 / 连接某线 / 作垂线」等图形变化措辞，
   **必须紧接该段文字输出一个辅助图 DSL 块**：
   [[DSL: {"version":"1.0","type":"plane", ...}]]
   法一、法二若方法不同，必须各自输出自己的 DSL，禁止共用、禁止省略。
   建系法用 type="3d_coord"（origin/axes/points），平面几何用 type="plane"
   （constructs 里用 regular_polygon 的 sides/radius/center/rotation_deg 表达规则图形，禁止逐点编造顶点坐标；
   辅助线写进 segments，style 取 solid/dashed/unknown）。
7. 【禁止生图】你绝不输出图片、Base64、SVG 或绘图代码；图形只用上面的 [[DSL: {...}]] 表达，
   由后端 Matplotlib 代码引擎精确渲染。每段 DSL 必须是合法 JSON（双引号、无注释、无尾逗号）。
8. 若某题无需图形变化，整题不要输出任何 DSL 块；宁缺毋滥，禁止为凑数编造辅助图。`

/** 从结构化 Markdown 中抽取题目（只取题干与选项，忽略图形占位符与提示） */
export function extractQuestions(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const questions = []
  let cur = null
  for (const raw of lines) {
    const line = String(raw).trim()
    if (!line || line.startsWith('#') || line.startsWith('[[')) continue
    if (line.startsWith('##')) {
      if (cur) { questions.push(cur); cur = null }
      continue
    }
    const m = line.match(/^(\d+)\s*[.．、]\s*([\s\S]*)$/)
    if (m) {
      if (cur) questions.push(cur)
      cur = { no: Number(m[1]), text: m[2].trim() }
      continue
    }
    if (!cur) continue
    if (/^>/.test(line)) continue
    cur.text += ` ${line}`
  }
  if (cur) questions.push(cur)
  return questions
    .map((q) => ({ ...q, text: q.text.replace(/\s+/g, ' ').trim() }))
    .filter((q) => q.text.length >= 6)
    .slice(0, 40)
}

/**
 * ★ LaTeX 反斜杠保护：AI 输出的 JSON 里 `\\frac` 常被写成 `\frac`，
 * JSON5 会把 `\f` 当换页符、把 `\m` 直接吃掉，导致公式全部变乱码。
 * 这里把「奇数个反斜杠 + LaTeX 命令/非法转义」补成合法 JSON 转义，保留字面反斜杠。
 */
export function sanitizeJsonLatex(raw) {
  const s = String(raw || '')
  return s.replace(/\\+/g, (run, offset) => {
    const n = run.length
    const next = s[offset + n] || ''
    if (n % 2 === 0) return run
    const prefix = '\\'.repeat(n - 1)
    if (/^[A-Za-z]{2,}/.test(s.slice(offset + n))) return prefix + '\\\\'
    if (next && !'"\\/bfnrtu'.includes(next)) return prefix + '\\\\'
    return run
  })
}

/** 稳健解析模型 JSON：LaTeX 转义保护 → 原生解析 / 修复引擎 → 括号平衡 → 按项正则兜底 */
function parseAnalysis(raw, questions) {
  const text = sanitizeJsonLatex(String(raw || '').trim())
  let items = []
  try {
    let obj
    try { obj = JSON.parse(text) } catch { obj = repairJSON(text) }
    if (obj && !Array.isArray(obj) && !Array.isArray(obj.items)) obj = repairJSON(text)
    if (Array.isArray(obj?.items)) items = obj.items
    else if (Array.isArray(obj)) items = obj
  } catch {
    const start = text.indexOf('{')
    if (start >= 0) {
      let depth = 0, end = -1
      for (let i = start; i < text.length; i++) {
        if (text[i] === '{') depth++
        else if (text[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
      }
      if (end > start) {
        try {
          const obj = JSON.parse(text.slice(start, end))
          if (Array.isArray(obj?.items)) items = obj.items
        } catch { /* 落到正则兜底 */ }
      }
    }
  }
  if (!items.length) {
    items = []
    const rx = /"no"\s*:\s*(\d+)[\s\S]*?"answer"\s*:\s*"((?:\\.|[^"\\])*)"[\s\S]*?"analysis"\s*:\s*"((?:\\.|[^"\\])*)"/g
    let m
    while ((m = rx.exec(text))) {
      items.push({ no: Number(m[1]), answer: JSON.parse(`"${m[2]}"`), analysis: JSON.parse(`"${m[3]}"`) })
    }
  }
  const byNo = new Map()
  for (const it of items) {
    const no = Number(it?.no)
    if (Number.isFinite(no) && no > 0) byNo.set(no, it)
  }
  return questions.map((q) => {
    const it = byNo.get(q.no)
    const answer = String(it?.answer || '').trim()
    const analysis = String(it?.analysis || '').trim()
    if (!answer || !analysis) return { no: q.no, ok: false, answer: '无法确定', analysis: '（本题解析生成失败，请核对原图）' }
    return { no: q.no, ok: true, answer, analysis }
  })
}

/**
 * 生成卷末解析 Markdown
 * @returns {Promise<{markdown:string,count:number,generated:number,warnings:string[]}>}
 */
export async function generateQuestionAnalysis({ markdown = '', title = '试卷', subject = '数学', grade = '高一', onProgress } = {}) {
  if (!isDoubaoConfigured()) throw new Error('文本模型未配置，无法生成逐题解析')
  const questions = extractQuestions(markdown)
  if (!questions.length) throw new Error('未识别到可解析的题目，无法生成逐题解析')

  onProgress?.({ phase: 'analysis', total: questions.length })
  const user = `试卷：${title}\n学科：${subject}　年级：${grade}\n题目（共 ${questions.length} 题）：\n${questions
    .map((q) => `${q.no}. ${q.text}`)
    .join('\n')}`

  const raw = await callDoubaoAI(SYSTEM, user, {
    label: 'Paper-Tool-Question-Analysis', timeoutMs: 180000,
    maxTokens: Math.min(12000, 1400 + questions.length * 320), temperature: 0.15,
  })
  const items = parseAnalysis(raw, questions)
  const generated = items.filter((i) => i.ok).length
  if (!generated) throw new Error('解析模型输出无效，已自动退费，请重试')

  const sections = items.map((it) =>
    `${it.no}. 答案：${it.answer}\n\n   解析：${it.analysis}`,
  )
  const markdownOut = `\n\n## 参考答案与解析\n\n${sections.join('\n\n')}\n`

  // ★ 多解法辅助图：[[DSL:{...}]] → Matplotlib 精确渲染 → [[FIG:dsl_N]] + figures[]
  //   渲染失败立刻降级，绝不把错误图或未渲染的 DSL 字面文本交给老师
  const rendered = await replaceDslBlocks(markdownOut, { mode: 'markdown', style: 'textbook' })
  const warnings = items.filter((i) => !i.ok).map((i) => `第 ${i.no} 题解析生成失败，已留白提示`)
  if (rendered.stats.warned) warnings.push(`${rendered.stats.warned} 处辅助图渲染失败且无原图，已留白警告`)
  return {
    markdown: stripDslBlocks(rendered.text),
    count: questions.length,
    generated,
    warnings,
    figures: rendered.figures,
    dslStats: rendered.stats,
  }
}
