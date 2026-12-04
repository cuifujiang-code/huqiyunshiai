/**
 * 学生试卷 / 答题卷识别
 *
 * 三种输入：
 *   1. 试卷（docx/pdf/图片）→ 解析出题目结构：题号、题型、题干、选项、分值
 *   2. 答题卷（图片/文件）    → 识别出学生每题作答
 *   3. 答案文件（docx/pdf/txt）→ 解析出标准答案
 *
 * 识别策略：
 *   - 试卷有可解析文本（docx/pdf）→ 走文本解析（准、快、保留 LaTeX）
 *   - 试卷是图片 → 走视觉模型（豆包/DeepSeek-Vision）识别结构
 *   - 答题卷 → 手写 OCR（阿里云）逐页识别，再按题号归位
 */
import { extractTextFromDocxBuffer } from './docxTextExtract.js'
import { parseAnswerText, parseAnswerTable } from './answerResolver.js'

/* ---------------------------------------------------------------- 试卷结构解析 */

/**
 * 分值来源优先级（铁律，绝不允许静默算错）：
 *   ① 卷面声明（每小题 X 分 / 题号行内「（X分）」）
 *   ② 细则给定（scoringRubricScores[no]）
 *   ③ AI 推断（aiScores[no]）
 *   ④ 默认兜底（defaultScores[qtype]，仅高三有全国卷通用结构默认值）
 *   ⑤ 四者皆无 → score=0 且 missingScore=true（前端提示核对，严禁按高三模板硬填）
 *
 * ⚠️ 高一/高二默认无兜底分值：各地考情差异极大，缺分必须显式暴露，不可猜。
 */
const GRADE_DEFAULT_SCORES = {
  高三: { 单选题: 5, 多选题: 6, 填空题: 5, 解答题: 0 },
  // 高一/高二刻意不设默认：考情差异大，缺分即标 missingScore
}

/**
 * 从试卷文本里解析出题目结构
 * @returns {Array} [{no, qtype, score, scoreSource, missingScore, stem, options}]
 */
export function parseExamStructure(text, {
  subject = '数学',
  grade = '高三',
  scoringRubricScores = null,   // ② 细则给定分值 { [no]: number }
  aiScores = null,              // ③ AI 推断分值 { [no]: number }
  defaultScores = undefined,    // ④ 默认兜底；undefined→按 grade 取内置表；null→不兜底
} = {}) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  // 默认兜底表：高三用内置全国卷结构；高一高二默认空（缺分暴露）
  const fallback = defaultScores === undefined
    ? (GRADE_DEFAULT_SCORES[String(grade).trim()] || {})
    : (defaultScores || {})

  let questions = []
  let cur = null
  let curType = '单选题'
  let mode = null
  let started = false          // 是否已越过卷首「注意事项」段
  let perScore = 0             // 当前题型的「每小题 X 分」
  let pendingOpt = ''          // 上一行是独立的选项字母（如 "A."），等待本行补内容
  const jumpDetected = { value: false, gaps: [] }  // 题号断号标记

  // 题型声明：「一、」「第一部分 」「Part I」等多种写法
  const secRe = /^(?:第?([一二三四五六七八九十]+)\s*部分|([一二三四五六七八九十]+))\s*[、.．､，,\s]\s*(.+)$/
  // 题型词表扩展：支持高一高二常见的证明/判断/应用/实验/探究/简答等
  const typeRe = /(单项选择题|多项选择题|不定项选择题|单选题|多选题|选择题|填空题|解答题|判断题|证明题|应用题|实验题|探究题|综合题|简答题|计算题|论述题)/
  const perRe = /每\s*(?:小题|题|道)\s*(\d+(?:\.\d+)?)\s*分/
  // 题号行内分值标注：「（5分）」「(12分)」「（本小题满分12分）」
  const inlineScoreRe = /(?:本小题满分|满分)?\s*(\d+(?:\.\d+)?)\s*分\s*[)）]/

  // 题号：可能与题干同行，也可能独立成行（PDF 常见："1." 单独一行）
  const qRe = /^(\d{1,2})\s*[.．、)）]\s*(.*)$/
  // 独立成行的题号（后面没有内容）
  const qOnlyRe = /^(\d{1,2})\s*[.．、)）]$/
  // ⚠️ 选项值不能用 [^A-H] 排除大写字母：几何/集合题选项常含 ABC 等点与线段名
  //    （如 "A. AC ⊥ BD"），排除法会让整题选项解析为空。
  //    改为非贪婪 + 前瞻「下一个选项字母+分隔符」，既保留分隔能力又允许字母内容。
  const optRe = /([A-HＡ-Ｈ])\s*[.．、)）:：]\s*(.*?)(?=\s*[A-HＡ-Ｈ]\s*[.．、)）:：]|$)/g

  /**
   * 分值四级判定（铁律）：卷面声明 > 细则 > AI > 默认兜底；全无则置 0 + missingScore=true。
   * @param {number} no 题号
   * @param {string} qtype 题型
   * @param {number} paperScore 卷面解析出的分值（每小题X分 / 题内（X分））
   * @returns {{score:number, scoreSource:string, missingScore:boolean}}
   */
  const resolveScore = (no, qtype, paperScore) => {
    const pick = (obj) => {
      const v = obj && (obj[String(no)] ?? obj[no])
      return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null
    }
    // ① 卷面声明（含题型「每小题X分」与题内「（X分）」，取更大者）
    if (paperScore > 0) return { score: paperScore, scoreSource: 'paper', missingScore: false }
    // ② 细则给定
    const rubric = pick(scoringRubricScores)
    if (rubric != null) return { score: rubric, scoreSource: 'rubric', missingScore: false }
    // ③ AI 推断
    const ai = pick(aiScores)
    if (ai != null) return { score: ai, scoreSource: 'ai', missingScore: false }
    // ④ 默认兜底（仅高三等有通用结构；高一高二为空 → 落入⑤）
    const def = fallback[qtype]
    if (Number.isFinite(Number(def)) && Number(def) > 0) {
      return { score: Number(def), scoreSource: 'default', missingScore: false }
    }
    // ⑤ 四者皆无：严禁硬填，暴露缺失
    return { score: 0, scoreSource: 'missing', missingScore: true }
  }

  for (const line of lines) {
    // 题型声明（必须在题号之前判断）
    const sm = secRe.exec(line)
    if (sm) {
      const secBody = sm[3] || sm[2] || sm[1] || ''
      const tm = typeRe.exec(secBody)
      if (tm) {
        curType = tm[1]
        if (curType === '单项选择题' || curType === '不定项选择题') curType = '单选题'
        if (curType === '多项选择题') curType = '多选题'
        const pm = perRe.exec(secBody)
        perScore = pm ? Number(pm[1]) : 0
        mode = null
        started = true
        continue
      }
    }
    if (!started) continue   // 卷首说明段（注意事项、考生须知）跳过

    // 题目
    const qm = qRe.exec(line)
    if (qm) {
      const no = Number(qm[1])
      const rest = qm[2]
      const isNewNo = cur === null || no > cur.no
      if (rest.length >= 3 || isNewNo) {
        if (cur) questions.push(cur)
        // 题号行内分值：「18. （本小题满分12分）…」→ 优先于题型默认值
        const im = inlineScoreRe.exec(rest)
        const inlineScore = im ? Number(im[1]) : 0
        const paperScore = inlineScore > 0 ? inlineScore : perScore
        const sd = resolveScore(no, curType, paperScore)
        cur = {
          no,
          qtype: curType,
          ...sd,
          stem: rest,
          options: [],
        }
        mode = 'stem'
        continue
      }
    }
    // 题号独立成行（PDF 常见）："1." 单独一行，题干在下面若干行。
    // 必须做「题号递增」校验，否则公式里以数字开头的行会被误判成新题。
    if (cur && /^\d{1,2}\s*[.．、)）]$/.test(line)) {
      const only = qOnlyRe.exec(line)
      if (only) {
        const no = Number(only[1])
        if (no > cur.no) {
          questions.push(cur)
          const sd = resolveScore(no, curType, perScore)
          cur = {
            no,
            qtype: curType,
            ...sd,
            stem: '',
            options: [],
          }
          mode = 'stem'
          continue
        }
      }
    }
    // 选项（一行可能有多个：A. xx  B. xx  C. xx）
    if (cur && /[A-HＡ-Ｈ]\s*[.．、)）]/.test(line)) {
      optRe.lastIndex = 0
      let om
      let found = false
      while ((om = optRe.exec(line)) !== null) {
        const letter = om[1].toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        const val = (om[2] || '').trim()
        if (val) {
          cur.options.push(`${letter}. ${val}`)
          found = true
        }
      }
      if (found) {
        mode = 'options'
        continue
      }
      // 选项字母独立成行（PDF 常见）："A." 单独一行，内容在下一行
      const solo = line.match(/^([A-HＡ-Ｈ])\s*[.．、)）:：]$/)
      if (solo) {
        pendingOpt = solo[1].toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        mode = 'options'
        continue
      }
    }
    if (!cur) continue
    if (pendingOpt) {
      // 上一行是 "A."，本行即该选项内容
      cur.options.push(`${pendingOpt}. ${line}`)
      pendingOpt = ''
      mode = 'options'
      continue
    }
    if (mode === 'stem') {
      cur.stem += line
    } else if (mode === 'options' && !/^[A-H][.．、)）]/.test(line)) {
      if (cur.options.length) {
        cur.options[cur.options.length - 1] += line
      }
    }
  }
  if (cur) questions.push(cur)

  // ── 清理：保留「从 1 开始、递增」的题号序列，但允许合理跳号 ──
  // 旧逻辑遇断号即 break，会把 A/B 卷跳号、选做题的全部后续题目丢弃。
  // 新逻辑：页眉页脚误判仍剔除（no<=0 或 >99 且无题干），但真实跳号保留并标记 jumpDetected。
  if (questions.length) {
    const startIdx = questions.findIndex((q) => q.no === 1)
    if (startIdx >= 0) {
      const kept = []
      let expect = 1
      for (let i = startIdx; i < questions.length; i++) {
        const q = questions[i]
        // 明显误判：题号异常大且无题干（页码/分数行）→ 跳过
        if (q.no > 99 && !q.stem) continue
        if (q.no > expect) {
          // 真实跳号：记录断点，保留该题（不再丢弃后续）
          jumpDetected.value = true
          if (jumpDetected.gaps.length < 10) {
            jumpDetected.gaps.push({ after: expect - 1, before: q.no, skipped: q.no - expect })
          }
        }
        kept.push(q)
        expect = q.no + 1
      }
      if (kept.length) questions = kept
    }
  }

  // 同题号去重（保留题干更长的那条）
  const dedup = new Map()
  for (const q of questions) {
    const prev = dedup.get(q.no)
    if (!prev || q.stem.length > prev.stem.length) dedup.set(q.no, q)
  }
  const result = [...dedup.values()].sort((a, b) => a.no - b.no)
  // 元数据挂到数组上（兼容现有 Array 返回契约，不破坏调用方）
  result.missingScoreCount = result.filter((q) => q.missingScore).length
  result.jumpDetected = jumpDetected.value
  result.jumpGaps = jumpDetected.gaps
  return result
}

/**
 * 从 docx 解析试卷结构（保留 LaTeX）
 */
export async function parseExamFromDocx(buffer, opts = {}) {
  const text = await extractTextFromDocxBuffer(buffer)
  return { text, questions: parseExamStructure(text, opts) }
}

/**
 * 从 PDF 解析试卷结构
 *
 * PDF 必须走 pdf-parse 提取文字层；直接按 utf8 解码得到的是乱码（实测踩过）。
 * 扫描版 PDF（无文字层）会返回空文本 —— 这时需要 OCR/视觉路径。
 */
export async function parseExamFromPdf(buffer, opts = {}) {
  const text = await extractPdfText(buffer)
  return {
    text,
    questions: text ? parseExamStructure(text, opts) : [],
    isScanned: !text || text.trim().length < 50,
  }
}

/* ---------------------------------------------------------------- 答题卷识别 */

/**
 * 从答题卷识别文本中提取学生作答
 *
 * 支持：
 *   "1.A 2.B 3.C" / "1．A" / "1、A" / "1）B" / 每行一题 / 表格行
 *   "第1题\n手写答案：A"（豆包视觉 OCR 的默认输出格式）
 *   "第1题 答案 A" / "第1题：A"
 *
 * 填空题的答案常常是数字（如 "12.5"），与"题号.答案"格式天然冲突。
 * 处理策略：先按「行」切分，一行内若有多个「数字.数字」形态，
 * 视为多个填空题的连续作答，按顺序分配题号。
 */
export function parseStudentAnswers(text) {
  const out = new Map()
  const s = String(text || '').replace(/\r/g, '\n')

  // ── 0. 「第N题」形态（豆包视觉 OCR 的典型输出）──
  //    "第1题" 后跟下一行 "手写答案：A" / "答案：A" / "A"
  parseCnNumberedAnswers(s, out)

  // 表格形态：题号 | 作答区 | 答案
  const tableRe = /([1-9]\d{0,2})\s*[|｜\t]\s*([^|｜\t]{0,60}?)\s*[|｜\t]\s*([A-HＡ-Ｈ][A-HＡ-Ｈ\s]*)/g
  let m
  while ((m = tableRe.exec(s)) !== null) {
    const no = Number(m[1])
    const ans = m[3].toUpperCase().replace(/[^A-H]/g, '')
    if (ans && !out.has(no)) out.set(no, ans)
  }

  // 逐行：题号 + 作答
  const lines = s.split('\n')
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue

    // 一行里多个「题号.答案」：填空题连续作答
    const multi = [...t.matchAll(/(\d{1,2})\s*[.．、)）]\s*(-?[\d.]+|[A-HＡ-Ｈ]{1,4})/g)]
    if (multi.length >= 2 && multi.every((x) => /^-?[\d.]+$/.test(x[2]))) {
      for (const x of multi) {
        const no = Number(x[1])
        if (!out.has(no)) out.set(no, x[2])
      }
      continue
    }

    // 一行里多个「题号.字母」：整行拆成多个题（如 "1.B 2.A 3.C"）
    const multiOpt = [...t.matchAll(/(\d{1,2})\s*[.．、)）]\s*([A-HＡ-Ｈ]{1,4})(?![a-zA-Z0-9])/g)]
    if (multiOpt.length >= 2) {
      for (const x of multiOpt) {
        const no = Number(x[1])
        const ans = x[2].toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        if (!out.has(no)) out.set(no, ans)
      }
      continue
    }

    const lm = t.match(/^([1-9]\d{0,2})\s*[.．、)）:：]\s*(.+)$/)
    if (lm) {
      const no = Number(lm[1])
      const val = lm[2].trim()
      if (!out.has(no) && val.length <= 120) out.set(no, val)
    }
  }

  // 整行形态：题号 + 选项字母（严格）
  const strict = /(?:^|[\s,，;；|])([1-9]\d{0,2})\s*[.．、)）:：]\s*([A-HＡ-Ｈ]{1,4})(?![a-zA-Z0-9])/g
  while ((m = strict.exec(s)) !== null) {
    const no = Number(m[1])
    let ans = m[2].toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    if (!out.has(no)) out.set(no, ans)
  }

  return out
}

/**
 * 解析「第N题」形态的作答
 *
 * 豆包视觉 OCR 的系统提示明确要求「按题号顺序输出，保留「第N题」等结构」，
 * 但默认解析器只认 "1. A" 这类格式 —— 导致 OCR 明明识别出来了，
 * 答案却全部丢失（表现为客观题 studentAnswer 为空、无法自动判分）。
 *
 * 支持的形态：
 *   第1题
 *   手写答案：A          ← 下一行
 *   第2题 答案：B        ← 同行
 *   第3题：A             ← 同行
 *   第4题               ← 无作答（跳过，不写入）
 *   第5题 未作答
 */
function parseCnNumberedAnswers(text, out) {
  const lines = String(text || '').split('\n')

  // 题号行：第1题 / 第 1 题 / （1）/ 1．
  const headRe = /^\s*(?:第\s*([0-9]{1,3})\s*题|[\(（]\s*([0-9]{1,3})\s*[\)）])\s*[:：]?\s*(.*)$/
  // 答案标签行：手写答案：A / 答案：A / 学生答案 A / 作答：A / 手写答案. A
  const labelRe = /^(?:学生)?(?:手写)?(?:答案|作答|填写)\s*[:：.．,，]?\s*(.+)$/

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim()
    if (!raw) continue

    const hm = raw.match(headRe)
    if (!hm) continue

    const no = Number(hm[1] || hm[2])
    if (!Number.isFinite(no) || no <= 0) continue

    // 同行答案
    let value = (hm[3] || '').trim()

    // 同行没有 → 看下一行
    if (!value) {
      const next = (lines[i + 1] || '').trim()
      const lm = next.match(labelRe)
      if (lm) {
        value = lm[1].trim()
        i++ // 消费掉答案行
      }
    }

    // 同行答案本身带「答案/作答」标签（如 "第3题 答案：C"）→ 剥掉标签
    if (value) {
      const strip = value.match(labelRe)
      if (strip) value = strip[1].trim()
    }

    if (!value) continue

    // 归一化全角字母
    value = value.toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))

    // 剥掉答案值前面的标点（OCR 常把「手写答案：A」读成「手写答案. A」）
    value = value.replace(/^[\s.．,，、:：;；\-—]+/, '').trim()

    // "未作答 / 未填写 / 空白" → 视为没作答
    if (/^(未作答|未填写|空白|无|略|未答|未做)[。.]?$/.test(value)) continue

    // 纯选项字母（可能带括号/空格）
    const optOnly = value.match(/^[\(（]?([A-H])[\)）]?$/)
    if (optOnly) {
      if (!out.has(no)) out.set(no, optOnly[1])
      continue
    }

    // 多个字母（多选）："AB" / "A、B" / "A B"
    const multi = value.match(/^[A-H](?:\s*[,、;；]?\s*[A-H])*$/)
    if (multi) {
      const letters = value.replace(/[^A-H]/g, '')
      if (letters && !out.has(no)) out.set(no, letters)
      continue
    }

    // 其它内容（解答题步骤、填空题数字）——限制长度，避免把整段 OCR 塞进来
    if (value.length <= 120 && !out.has(no)) out.set(no, value)
  }
}

/**
 * 答题卷图片 OCR —— 双通道
 *
 * 两个部署环境的能力不同：
 *   · 服务器 /var/teacher-api 有 doubaoVisionOcr.js，但没有 alibabaHandwritingOcr.js
 *   · 本地开发有 alibabaHandwritingOcr.js
 * 所以用动态 import 做降级：豆包视觉优先，阿里云手写 OCR 兜底。
 * 两者返回值结构一致：{ combinedText, incomplete, pageCount }
 *
 * @param {Array} images [{base64, name, mimeType}]
 * @returns {Promise<string>} 合并后的识别文本
 */
export async function ocrAnswerSheetImages(images, onProgress) {
  const errors = []

  if (!Array.isArray(images) || !images.length) {
    throw new Error('答题卷没有可识别的图片')
  }

  // ⚠️ 前置校验：只接受真正的图片。
  //    之前把 PDF 字节当图片 base64 送豆包，Ark 会返回
  //    "Invalid base64 image_url"（400），错误信息完全看不出真实原因。
  const bad = images.find((img) => !looksLikeImageBase64(img?.base64))
  if (bad) {
    throw new Error(
      `答题卷「${bad?.name || '未命名'}」不是有效图片数据。` +
        '请上传 png/jpg/webp 图片；扫描版 PDF 请先转成图片，或改用「答题卷照片」入口。',
    )
  }

  try {
    const { recognizeHandwritingImagesDoubao } = await import('../doubaoVisionOcr.js')
    const r = await recognizeHandwritingImagesDoubao(images, onProgress)
    if (r?.combinedText && r.combinedText.trim().length > 20) return r
    errors.push('豆包视觉返回为空')
  } catch (err) {
    errors.push(`豆包视觉不可用: ${friendlyVisionError(err)}`)
  }

  try {
    const { recognizeHandwritingImages } = await import('../alibabaHandwritingOcr.js')
    const r = await recognizeHandwritingImages(images, onProgress)
    if (r?.combinedText && r.combinedText.trim().length > 20) {
      return { ...r, parts: null }
    }
    errors.push('阿里云返回为空')
  } catch (err) {
    errors.push(`阿里云不可用: ${friendlyOcrError(err)}`)
  }

  throw new Error(`答题卷 OCR 全部通道失败：${errors.join(' | ')}`)
}

/** 通过 base64 头判断是否图片（PNG/JPEG/GIF/WEBP/BMP 魔数） */
function looksLikeImageBase64(base64) {
  if (typeof base64 !== 'string' || base64.length < 16) return false
  const head = base64.slice(0, 24)
  // PDF: JVBERi0
  if (head.startsWith('JVBERi0')) return false
  // ZIP/DOCX: UEsDB / PK
  if (head.startsWith('UEsDB') || head.startsWith('PK')) return false
  return true
}

/** 豆包视觉错误 → 人话提示 */
function friendlyVisionError(err) {
  const raw = String(err?.message || err || '')
  if (/Invalid base64 image_url/i.test(raw)) {
    return '图片数据格式不被豆包接受（可能是文件不是图片，或 base64 传输被截断）'
  }
  if (/HTTP 401|Unauthorized/i.test(raw)) {
    return '豆包 API Key 无效或未生效'
  }
  if (/超时|timed out|AbortError/i.test(raw)) {
    return '豆包视觉调用超时'
  }
  return raw.slice(0, 160)
}

/** 阿里云 OCR 错误 → 人话提示 */
function friendlyOcrError(err) {
  const raw = String(err?.message || err || '')
  if (/not activated|未开通/i.test(raw)) {
    return '阿里云 OCR 服务未开通（可在阿里云控制台开通「文字识别」后启用此兜底通道）'
  }
  if (/InvalidAccessKeyId|InvalidSignature/i.test(raw)) {
    return '阿里云 OCR 密钥无效'
  }
  return raw.slice(0, 160)
}

/**
 * 识别答题卷（图片）→ 学生作答
 * @param {Array} images [{base64, name, mimeType}]
 */
export async function recognizeAnswerSheet(images) {
  if (!images?.length) return new Map()
  const merged = await ocrAnswerSheetImages(images)
  return { answers: parseStudentAnswers(merged), rawText: merged }
}

/* ---------------------------------------------------------------- 答案文件 */

/**
 * 从「试卷 + 解析」类文档里抽取标准答案。
 *
 * 做法：先按题号把文本切块，再在每块内找【答案】/【参考答案】标记。
 * （直接用全局正则回溯找题号会跨题匹配，导致答案错位 —— 实测踩过）
 */
export function extractStandardAnswers(text) {
  const s = String(text || '').replace(/\r/g, '\n')
  const out = {}
  const reference = {}   // 解答题的参考解答（文字），仅供 AI 批改参考，不用于自动判分

  // 定位所有题号出现的位置
  const marks = []
  const qRe = /(?:^|[\n。；;])(\d{1,2})\s*[.．、)）]\s*([^\n]{0,80})/g
  let m
  while ((m = qRe.exec(s)) !== null) {
    marks.push({ no: Number(m[1]), at: m.index, head: m[2] })
  }

  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].at
    const end = i + 1 < marks.length ? marks[i + 1].at : s.length
    const block = s.slice(start, end)
    const am = block.match(/【\s*(?:参考)?答案\s*】\s*[:：]?\s*([^\n【]{1,24})/)
    if (!am) continue
    const no = marks[i].no
    let ans = am[1].trim().toUpperCase()
    ans = ans.replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    ans = ans.replace(/^[.．、:：\s]+/, '').split(/\s{2,}|\t/)[0].trim()
    if (!ans) continue
    // 只有「选项字母组合」或「纯数字/简单表达式」才算可自动判分的标准答案
    const isOption = /^[A-H]{1,4}$/.test(ans)
    const isShort = ans.length <= 12 && !/[（(]/.test(ans)
    if (isOption || isShort) {
      if (out[no] === undefined) out[no] = ans
    } else {
      // 解答题的文字答案 → 参考解答
      if (reference[no] === undefined) {
        reference[no] = block.slice(0, 600).trim()
      }
    }
  }
  out.__reference = reference
  return out
}

/**
 * 从答案文件（docx/pdf/txt）解析标准答案
 */
export async function parseAnswerFile(buffer, fileName = '') {
  const name = String(fileName).toLowerCase()
  let text = ''
  if (name.endsWith('.docx')) {
    text = await extractTextFromDocxBuffer(buffer)
  } else if (name.endsWith('.pdf')) {
    text = await extractPdfText(buffer)
  } else {
    text = Buffer.from(buffer).toString('utf8')
  }
  // 两种来源都试：结构化的【答案】标记 + 纯答案表
  // 表格型答案优先 —— 教辅 PDF 最常见格式，且行内正则会把评分说明里的
  // 「1．本解答给出…」误当成答案（实测踩过）
  const answers = {
    ...parseAnswerText(text),
    ...parseAnswerTable(text),
    ...extractStandardAnswers(text),
  }
  return { text, answers }
}

/**
 * PDF 文本提取
 *
 * 注意：必须用 `pdf-parse/lib/pdf-parse.js` 这个内部入口 ——
 *   ① pdf-parse 的 index.js 会附带跑自测代码（Serverless 下会误触发）
 *   ② v1.1.1 的默认导出是 { PDFParse } 而非函数，直接 import 拿不到可调用对象
 * 参考 server/examParser.js 的同名实现。
 */
export async function extractPdfText(buffer) {
  try {
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const pdfParse = require('pdf-parse/lib/pdf-parse.js')
    if (typeof pdfParse !== 'function') {
      throw new Error('pdf-parse 模块加载异常，请检查依赖安装')
    }
    const data = await pdfParse(buffer)
    return (data?.text || '').trim()
  } catch (err) {
    console.warn('[paperRecognizer] PDF 文本提取失败:', err?.message)
    return ''
  }
}
