/**
 * server/diagnosis/diagnosisEngine.js —— AI 精准对比诊断引擎
 *
 * 流程：
 *   1. 解析试卷 PDF → 提取标准题目与标准答案（pdf-parse）
 *   2. 豆包视觉 OCR → 识别学生手写答题卡内容
 *   3. 逐题对齐（题目文本 ↔ 学生作答），DeepSeek 判定对错并给出错因
 *   4. 汇总失分结构（知识/能力/技巧/心理四类）、薄弱知识点、错题溯源、改进计划
 *   5. 推荐题：优先从本地题库按知识点检索，保证「推荐题可溯源到题库原文」
 *
 * 设计原则：**每道题的结论都必须能被追溯**
 *   - wrongQuestions[].id 指向原题
 *   - studentAnswer 是 OCR 到的学生原始作答（不做美化）
 *   - correctAnswer 来自试卷标准答案
 *   - thinkingBlock 是模型的判定理由
 *   - recommendedExercises[].id 指向 teacher_question_bank 的真实行 id
 */
import { recognizeHandwritingImagesDoubao, isDoubaoVisionOcrConfigured } from '../doubaoVisionOcr.js'
import { callDeepSeekWithTimeout, isDeepSeekAvailable, safeAiCall } from '../aiProviders.js'
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../supabaseAdmin.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'

const OCR_MAX_IMAGES = 5
const BANK_SUBJECT = '数学'

// ------------------------------------------------------------------ PDF 解析

/** 从 base64 PDF 提取文本（纯文本型试卷可提取；扫描件走 OCR 兜底） */
async function extractPdfText(base64) {
  try {
    const { default: pdfParse } = await import('pdf-parse/lib/pdf-parse.js')
    const buf = Buffer.from(base64, 'base64')
    const res = await pdfParse(buf)
    const text = String(res?.text || '').trim()
    return { text, pages: res?.numpages || 0, ok: text.length > 20 }
  } catch (e) {
    console.warn('[diagnosis] PDF 文本提取失败', e?.message)
    return { text: '', pages: 0, ok: false }
  }
}

/**
 * 从试卷文本中切出「题目 + 标准答案」对。
 *
 * 关键处理：
 *  1. 先剔除 PDF 页眉页脚（日期行、文件名行、页码 "1/3"）
 *  2. 按行首题号严格切分（题号后必须跟内容，避免把公式里的数字误判为题号）
 *  3. 答案/解析保留在所属题目块内（切分点在题号前，不在答案后）
 */
export function parsePaperQuestions(paperText) {
  const raw = String(paperText || '').replace(/\r\n/g, '\n')
  if (!raw.trim()) return []

  // 1.1 清理页眉页脚
  const lines = raw.split('\n')
  const cleaned = lines
    .filter((l) => {
      const t = l.trim()
      if (!t) return true
      // 页码 "1/3" "2 / 12"
      if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(t)) return false
      // 日期时间行 "2026/11/6 10:05"
      if (/^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}(\s+\d{1,2}:\d{2})?$/.test(t)) return false
      // 文件名行（含 .html/.pdf 且有路径分隔）
      if (/\.(html?|pdf|docx?)\b/i.test(t) && /[\\/]/.test(t)) return false
      return true
    })
    .join('\n')

  // 1.2 按行首题号切分：题号必须在行首，且后跟分隔符
  const QUESTION_LINE = /^[\s　]*(\d{1,2})[\s　]*[．.、）)]\s*(?=\S)/
  const blocks = []
  let cur = null
  for (const line of cleaned.split('\n')) {
    const m = line.match(QUESTION_LINE)
    if (m) {
      if (cur) blocks.push(cur)
      cur = { num: Number(m[1]), lines: [line.slice(m[0].length)] }
    } else if (cur) {
      cur.lines.push(line)
    } else {
      // 题号之前的内容（标题、说明）→ 丢弃或作为前置信息
      if (!blocks.length && line.trim()) blocks.push({ num: 0, lines: [line] })
    }
  }
  if (cur) blocks.push(cur)

  const out = []
  for (const blk of blocks) {
    if (blk.num === 0) continue // 前置信息（标题等），不作为题目
    const body = blk.lines.join('\n').trim()
    if (!body || body.length < 6) continue

    // 答案：优先【答案】标记，其次 "答案:" 形式
    let answer = ''
    const ansMark = body.match(/【答案】\s*([^\n【]{1,50})/)
    if (ansMark) answer = ansMark[1].trim()
    else {
      const ansPlain = body.match(/(?:^|\n)\s*(?:答案|参考答案)\s*[:：]\s*([^\n]{1,40})/)
      if (ansPlain) answer = ansPlain[1].trim()
    }

    // 解析
    let analysis = ''
    const anaMark = body.match(/【(?:解析|详解|解答过程)】\s*([\s\S]{1,800})/)
    if (anaMark) analysis = anaMark[1].trim()

    // 题干：去掉答案/解析段
    const stem = body
      .replace(/【答案】[\s\S]{0,80}/g, '')
      .replace(/【(?:解析|详解|解答过程)】[\s\S]{0,900}/g, '')
      .replace(/(?:^|\n)\s*(?:答案|参考答案)\s*[:：][^\n]{0,40}/g, '')
      .trim()

    if (!stem) continue

    // 选项
    const options = []
    const optMatch = stem.match(/[A-DＡ-Ｄ][．.、]\s*[^\n]{1,80}(?=\s*[A-DＡ-Ｄ][．.、]|$)/g)
    if (optMatch) {
      for (const mm of optMatch) {
        const t = mm.replace(/\s+/g, ' ').trim()
        if (t) options.push(t)
      }
    }

    out.push({
      index: out.length + 1,
      number: blk.num,
      stem: stem.slice(0, 1200),
      options,
      answer: answer.slice(0, 60),
      analysis: analysis.slice(0, 800),
      raw: body.slice(0, 2000),
    })
  }
  return out
}

// ------------------------------------------------------------------ 题目对齐

/**
 * 把 OCR 到的手写作答文本切成一段段（按题号）。
 *
 * 兼容 OCR 可能出现的多种题号写法：
 *   "1."  "1、"  "1．"  "(1)"  "（1）"  "第1题"  "第1题."  "1、"
 * 以及 OCR 把题号识别成全角数字的情况。
 *
 * 返回 Map：题号 → 作答文本（保留题号信息，用于与试卷题号对齐）。
 */
export function splitStudentAnswers(ocrText, expectedCount) {
  const text = String(ocrText || '').replace(/\r\n/g, '\n')
  if (!text.trim()) return []

  // 去掉「--- 答题卡第 N 张 ---」这类分页标记，避免干扰切分
  const cleaned = text.replace(/---[^\n]*答题卡[^\n]*---/g, '')

  // 题号行首匹配：支持「1.」「1、」「(1)」「（1）」「第1题」「第1题.」
  const QUESTION_START =
    /(?:^|\n)[ \t　]*(?:第[ \t　]*)?[（(]?[ \t　]*(\d{1,2})[ \t　]*(?:题)?[）)]?[ \t　]*[．.、,，:：]?[ \t　]*(?=\S)/g

  const segments = []
  let match
  const re = new RegExp(QUESTION_START.source, 'g')
  while ((match = re.exec(cleaned)) !== null) {
    const num = Number(match[1])
    if (!num || num > 60) continue
    segments.push({ num, start: match.index, bodyStart: re.lastIndex })
  }

  // 题号必须递增（避免把答案里的数字误判为题号）
  const valid = []
  let last = 0
  for (const s of segments) {
    if (s.num > last && s.num <= last + 3) {
      valid.push(s)
      last = s.num
    }
  }

  if (valid.length >= 2) {
    const map = new Map()
    valid.forEach((s, i) => {
      const end = i + 1 < valid.length ? valid[i + 1].start : cleaned.length
      map.set(s.num, cleaned.slice(s.bodyStart, end).trim())
    })
    return map
  }

  // 退化：按空行切（下标对应）
  let parts = cleaned.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean)
  if (parts.length < 2 && expectedCount > 0) {
    parts = cleaned.split(/\n/).map((s) => s.trim()).filter(Boolean)
  }
  const map = new Map()
  parts.forEach((p, i) => map.set(i + 1, p))
  return map
}

/** 归一化答案文本，便于比对（去掉空白、常见等价写法） */
function normalizeAnswer(s) {
  return String(s || '')
    .replace(/[\s　]/g, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[。，,；;：:]/g, '')
    .toUpperCase()
}

// ------------------------------------------------------------------ 题库检索


/** 清理学生作答：去掉 OCR 残留的题号、点号、下划线占位；空则返回「（未作答）」 */
function cleanStudentAnswer(raw) {
  const s = String(raw || '')
    .replace(/^[\s　]*[\d]{1,2}[\s　]*[．.、,，:：]?\s*/, '')  // 去掉行首题号
    .replace(/^[题第\s\d．.、]+/, '')                            // 去掉「题.」「第1题.」等残留
    .replace(/[_＿—\-]{2,}/g, '')                              // 去掉下划线占位
    .replace(/^[\s　]*[．.、,，:：]\s*/, '')                     // 去掉残留标点
    .trim()
  return s || '（未作答）'
}

/**
 * 从题干抽取检索关键词。
 *
 * 思路：试卷题干里的 LaTeX 记号会把句子切碎，直接取长片段匹配不到题库。
 * 改为：
 *   1. 先剥掉 LaTeX 记号（$...$、\(...\)、\[...\]）
 *   2. 抽取「专有名词型」中文短语（如 等差数列、集合的交集、向量的数量积）
 *   3. 同时保留 2-6 字的中文词作为候选（数量积、垂直、零点、通项…）
 */
export function extractSearchKeywords(stem) {
  const plain = String(stem || '')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
    .replace(/\\\([\s\S]*?\\\)/g, ' ')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/\s+/g, ' ')

  const out = []
  const seen = new Set()
  const push = (s) => {
    const t = String(s || '').trim()
    if (!t || t.length < 2 || t.length > 30) return
    if (seen.has(t)) return
    seen.add(t)
    out.push(t)
  }

  // 1) 领域专有短语（4-12 字，优先）
  const phrases = plain.match(/[\u4e00-\u9fa5]{4,12}/g) || []
  // 过滤掉「已知」「那么」「下列」「分别为」这类无区分度的词
  const STOP = new Set(['已知', '那么', '下列', '分别为', '使得', '记为', '满足', '下列各', '如果', '设函数', '已知函数'])
  for (const p of phrases) {
    if (STOP.has(p)) continue
    push(p)
  }

  // 2) 短词（2-6 字）：补充覆盖
  const shorts = plain.match(/[\u4e00-\u9fa5]{2,6}/g) || []
  for (const s of shorts) {
    if (STOP.has(s)) continue
    push(s)
  }

  // 3) 常见学科关键词白名单优先
  const PRIORITY = [
    '等差数列', '等比数列', '集合的交集', '集合的并集', '向量的数量积', '向量的夹角',
    '函数的零点', '函数单调性', '导数', '三角函数', '一元二次不等式', '数列通项',
    '复数', '圆锥曲线', '抛物线', '双曲线', '椭圆', '排列组合', '二项式定理',
    '概率', '独立性', '直线与圆', '充分条件', '必要条件', '命题', '平面向量',
  ]
  const prioritized = PRIORITY.filter((k) => plain.includes(k))
  for (const k of prioritized) push(k)

  return [...prioritized, ...out].slice(0, 6)
}

/**
 * 按题干关键词检索本地题库，返回真实题目（可溯源）。
 * 检索失败不阻塞主流程。
 */
async function searchBankQuestions(stems, limit = 8) {
  if (!isSupabaseAdminConfigured()) return []
  try {
    const admin = getSupabaseAdmin()
    const results = []
    const seen = new Set()

    for (const item of stems.slice(0, limit)) {
      const keywords = extractSearchKeywords(item.stem)
      if (!keywords.length) continue
      let got = 0

      for (const kw of keywords) {
        if (got >= 2) break
        // content 与 knowledge_point 双字段匹配
        const { data, error } = await admin
          .from('teacher_question_bank')
          .select('id, content, answer, analysis, knowledge_point, difficulty, subject, question_type')
          .or(`content.ilike.%${kw}%,knowledge_point.ilike.%${kw}%`)
          .limit(3)
        if (error || !Array.isArray(data) || !data.length) continue
        for (const row of data) {
          if (seen.has(row.id)) continue
          seen.add(row.id)
          results.push({ ...row, matchedStem: item.stem, matchedKeyword: kw })
          got++
        }
      }
    }
    return results
  } catch (e) {
    console.warn('[diagnosis] 题库检索失败', e?.message)
    return []
  }
}

// ------------------------------------------------------------------ 主流程

/**
 * 步骤 1：OCR 答题卡 + 解析试卷
 */
export async function runOcrPhase(payload) {
  const { examFileBase64, examFileName, answerImages = [] } = payload

  // 1.1 试卷文本
  let paperText = ''
  let paperSource = 'none'
  if (examFileBase64 && /\.pdf$/i.test(examFileName || '')) {
    const r = await extractPdfText(examFileBase64)
    paperText = r.text
    paperSource = r.ok ? 'pdf-text' : 'pdf-empty'
  }

  // 1.2 答题卡 OCR（豆包视觉）
  let ocrText = ''
  let ocrSource = 'none'
  const images = (answerImages || []).slice(0, OCR_MAX_IMAGES)
  if (images.length && isDoubaoVisionOcrConfigured()) {
    try {
      const res = await recognizeHandwritingImagesDoubao(
        images.map((im) => ({ base64: im.base64, fileName: im.name, mimeType: im.mimeType })),
      )
      // recognizeHandwritingImagesDoubao 返回 { combinedText, incomplete, pageCount }
      ocrText = String(res?.combinedText || '').trim()
      ocrSource = ocrText ? 'doubao-vision' : 'ocr-empty'
    } catch (e) {
      console.warn('[diagnosis] 答题卡 OCR 失败', e?.message)
      ocrSource = 'ocr-error:' + (e?.message || '').slice(0, 120)
    }
  }

  const questions = parsePaperQuestions(paperText)
  const studentAnswers = splitStudentAnswers(ocrText, questions.length)
  const answerCount = studentAnswers instanceof Map ? studentAnswers.size : (studentAnswers || []).length

  return {
    paperText,
    paperSource,
    ocrText,
    ocrSource,
    questions,
    studentAnswers,
    ocrIncomplete: !ocrText || (questions.length > 0 && answerCount === 0),
  }
}

/**
 * 步骤 2：逐题对比 + 生成诊断报告
 */
export async function runAnalysisPhase(payload, ocr) {
  const {
    examType = '模拟考',
    subject = BANK_SUBJECT,
    score = 0,
    fullScore = 100,
    gradeRank,
    confusion = '',
    userId,
  } = payload

  const questions = ocr?.questions || []
  const studentAnswers = ocr?.studentAnswers || []
  const paperText = ocr?.paperText || ''
  const ocrText = ocr?.ocrText || ''

  if (!questions.length && !ocrText) {
    throw new Error('未能从试卷或答题卡中解析出任何内容，无法生成诊断报告')
  }

  // 2.1 组装逐题对比材料
  // 按原始题号对齐试卷题目与学生作答
  // （学生可能跳题/只写部分，不能按下标硬对齐；试卷题号也未必从 1 连续）
  const answerMap = studentAnswers instanceof Map
    ? studentAnswers
    : new Map((studentAnswers || []).map((v, i) => [i + 1, v]))

  const pairs = questions.map((q) => ({
    index: q.number || q.index,      // 用原始题号，便于与答题卡对齐
    seq: q.index,                    // 连续序号，仅用于展示
    stem: q.stem,
    options: q.options,
    standardAnswer: q.answer,
    standardAnalysis: q.analysis,
    studentAnswer: answerMap.get(q.number || q.index) || '',
  }))

  // 2.2 DeepSeek 逐题判定
  const judged = await judgeQuestions(pairs, subject, confusion)

  // 2.3 先算出薄弱知识点，再据此检索题库 ——
  //     推荐练习必须针对学生真正的薄弱点，而不是随便推几道题库里有的题
  const weakPoints = extractWeakPoints(judged)

  // 2.4 题库检索（推荐题可溯源到 teacher_question_bank 的真实行）
  const weakKpNames = weakPoints
    .map((k) => k.name)
    .filter((n) => n && n !== '未标注知识点')
  const bankHits = await searchBankQuestions(
    weakKpNames.length
      ? weakKpNames.map((name) => ({ stem: name }))
      : questions.map((q) => ({ stem: q.stem })),
    weakKpNames.length ? 8 : 6,
  )

  // 2.5 汇总报告
  const report = buildReport({
    examType, subject, score, fullScore, gradeRank, confusion,
    judged, bankHits, paperText, ocrText, weakPoints,
    hasPaper: questions.length > 0,
    hasOcr: !!ocrText,
  })

  return report
}

/** 从判定结果中聚合薄弱知识点 */
function extractWeakPoints(judged) {
  const wrong = judged.filter((j) => !j.isCorrect)
  const kpMap = new Map()
  for (const w of wrong) {
    const kp = (w.knowledgePoint || '').trim() || '未标注知识点'
    if (!kpMap.has(kp)) kpMap.set(kp, { name: kp, items: [] })
    kpMap.get(kp).items.push(w)
  }
  return [...kpMap.values()]
    .map((g) => ({
      id: 'kp_' + Buffer.from(g.name).toString('base64url').slice(0, 16),
      name: g.name,
      weight: wrong.length ? Math.round((g.items.length / wrong.length) * 100) : 0,
      typicalWrong: g.items[0]?.errorReason || '',
      correctSolution: g.items[0]?.standardAnalysis || g.items[0]?.thinkingBlock || '',
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 10)
}

/** DeepSeek 逐题判定对错与错因 */
async function judgeQuestions(pairs, subject, confusion) {
  if (!pairs.length) return []
  if (!isDeepSeekAvailable()) {
    // 无 AI 时降级：只做答案文本比对，不猜错因
    return pairs.map((p) => ({
      ...p,
      isCorrect: isAnswerMatch(p.studentAnswer, p.standardAnswer),
      lostScore: 0,
      errorType: 'unknown',
      errorReason: 'AI 服务不可用，仅做文本比对',
      knowledgePoint: '',
      thinkingBlock: '',
    }))
  }

  const material = pairs
    .map((p) => {
      const optText = p.options.length ? '\n选项：' + p.options.join(' ') : ''
      return `【第${p.index}题】\n题干：${p.stem}${optText}\n标准答案：${p.standardAnswer || '（试卷未给出）'}\n标准解析：${(p.standardAnalysis || '（无）').slice(0, 300)}\n学生作答：${p.studentAnswer || '（未作答/未识别）'}`
    })
    .join('\n\n')

  const system = `你是一名经验丰富的${subject}教师，正在为学生做逐题批改与学情诊断。

请对每一道题判定学生作答是否正确，并分析失分原因。

只输出 JSON，格式如下（不要任何其他文字）：
{
  "items": [
    {
      "index": 1,
      "isCorrect": true,
      "lostScore": 0,
      "errorType": "knowledge|ability|skill|psychology|blank",
      "knowledgePoint": "该题考查的核心知识点，如：函数单调性",
      "errorReason": "若错误，说明具体错在哪一步；若正确，简要说明思路要点（30字内）",
      "thinkingBlock": "你的判定依据与推导过程（80字内）"
    }
  ]
}

判定要求：
1. 学生作答为空（未作答/未识别）→ isCorrect=false, errorType="blank", errorReason="未作答"
2. errorType 含义：knowledge=知识点没掌握；ability=能力不足（推理/计算/建模）；skill=应试技巧（审题/表述/步骤规范）；psychology=心理因素（紧张/粗心/时间分配）
3. lostScore 为该题失分值（按满分均分估算，取 0 或正数）
4. 必须覆盖所有给出的题目，index 与题目序号一致
5. 若学生作答与标准答案表述不同但数学等价（如 "0.5" 与 "1/2"、"x=2" 与 "2"），仍判正确`

  const user = `以下是 ${pairs.length} 道题的批改材料：\n\n${material}\n\n${confusion ? `学生自述的困惑：${confusion}\n\n` : ''}请逐题判定。`

  const res = await safeAiCall('DeepSeek-diagnosis-judge', isDeepSeekAvailable, () =>
    callDeepSeekWithTimeout(system, user, { label: 'Diagnosis-Judge', temperature: 0.1, maxTokens: 6000 }),
  )

  if (!res.ok) {
    console.warn('[diagnosis] AI 判定失败，降级为答案文本比对', res.error)
    // 降级：用标准答案与学生作答做文本比对（能判对错，但给不出错因）
    return pairs.map((p) => ({
      ...p,
      isCorrect: isAnswerMatch(p.studentAnswer, p.standardAnswer),
      lostScore: 0,
      errorType: 'unknown',
      errorReason: 'AI 判定失败，已降级为答案文本比对：' + String(res.error || '').slice(0, 100),
      knowledgePoint: '',
      thinkingBlock: '',
    }))
  }

  let parsed = null
  try {
    parsed = repairJSON(res.result)
  } catch (e) {
    console.warn('[diagnosis] AI 返回 JSON 解析失败', e?.message)
  }

  // repairJSON 有多种解析策略，返回形态不止一种：
  //   ① { items: [...] }        —— 原生 JSON.parse
  //   ② [...]                   —— extractObjectsByRegex（每题一个对象被摊平成数组）
  //   ③ { items: [...] } 之外的其它包装
  // 这里统一归一化成数组
  const items = normalizeJudgeItems(parsed)

  if (!items.length) {
    console.warn('[diagnosis] AI 返回的 items 为空，降级为答案文本比对', String(res.result || '').slice(0, 200))
    return pairs.map((p) => ({
      ...p,
      isCorrect: isAnswerMatch(p.studentAnswer, p.standardAnswer),
      lostScore: 0,
      errorType: 'unknown',
      errorReason: 'AI 返回结果无法解析，已降级为答案文本比对',
      knowledgePoint: '',
      thinkingBlock: '',
    }))
  }

  return pairs.map((p) => {
    const hit = items.find((it) => Number(it?.index) === p.index)
    if (!hit) {
      // AI 没覆盖这一题 → 用文本比对兜底，标记为待人工确认
      return {
        ...p,
        isCorrect: isAnswerMatch(p.studentAnswer, p.standardAnswer),
        lostScore: 0,
        errorType: 'unknown',
        errorReason: 'AI 未对该题给出判定，已用答案文本比对兜底',
        knowledgePoint: '',
        thinkingBlock: '',
      }
    }
    return {
      ...p,
      isCorrect: !!hit.isCorrect,
      lostScore: Number(hit.lostScore || 0),
      errorType: hit.errorType || 'unknown',
      knowledgePoint: String(hit.knowledgePoint || '').slice(0, 80),
      errorReason: String(hit.errorReason || '').slice(0, 300),
      thinkingBlock: String(hit.thinkingBlock || '').slice(0, 400),
    }
  })
}

/**
 * 把 repairJSON 的各种返回形态归一化为「逐题判定数组」。
 * 兼容：{items:[...]} / [...] / {data:{items:[...]}} / 单个对象
 */
function normalizeJudgeItems(parsed) {
  if (!parsed) return []
  if (Array.isArray(parsed)) {
    return parsed.filter((x) => x && typeof x === 'object' && 'index' in x)
  }
  if (typeof parsed === 'object') {
    const candidates = [parsed.items, parsed.results, parsed.result, parsed.data, parsed.list]
    for (const c of candidates) {
      if (Array.isArray(c) && c.length) return c
      if (c && typeof c === 'object' && Array.isArray(c.items)) return c.items
    }
    // 单个判定对象
    if ('index' in parsed) return [parsed]
  }
  return []
}

/**
 * 学生作答与标准答案的文本比对（降级兜底）。
 * 处理：空白归一化、数学等价写法（0.5 vs 1/2）、选择题字母。
 */
function isAnswerMatch(studentAnswer, standardAnswer) {
  const s = normalizeAnswer(studentAnswer)
  const a = normalizeAnswer(standardAnswer)
  if (!s || !a) return false
  if (s === a) return true
  // 学生可能写了 "B" 而标准答案是 "B"；或写了 "选B" / "B."
  const sLetter = s.match(/[A-D]/)?.[0]
  const aLetter = a.match(/^([A-D])/)?.[1]
  if (sLetter && aLetter && sLetter === aLetter && s.length <= 12) return true
  // 数字等价：0.5 与 1/2
  const num = (x) => {
    try {
      const v = eval(x.replace(/[^0-9.\/+\-*()]/g, ''))
      return Number.isFinite(v) ? v : null
    } catch { return null }
  }
  const sn = num(s)
  const an = num(a)
  if (sn !== null && an !== null && Math.abs(sn - an) < 1e-9) return true
  return false
}

/** 汇总成前端期望的 DiagnosisReport 结构 */
function buildReport(ctx) {
  const {
    examType, subject, score, fullScore, gradeRank, confusion,
    judged, bankHits, paperText, ocrText, hasPaper, hasOcr,
  } = ctx

  const wrong = judged.filter((j) => !j.isCorrect)
  const totalLost = judged.reduce((s, j) => s + (Number(j.lostScore) || 0), 0)

  // 失分结构（按 errorType 归类）
  const typeMeta = {
    knowledge: { label: '知识缺陷型', color: '#ef4444' },
    ability: { label: '能力不足型', color: '#f97316' },
    skill: { label: '应试技巧型', color: '#eab308' },
    psychology: { label: '心理因素型', color: '#3b82f6' },
    blank: { label: '未作答型', color: '#94a3b8' },
    unknown: { label: '待人工判定', color: '#a855f7' },
  }
  const buckets = new Map()
  for (const w of wrong) {
    const k = typeMeta[w.errorType] ? w.errorType : 'unknown'
    if (!buckets.has(k)) buckets.set(k, { type: k, items: [] })
    buckets.get(k).items.push(w)
  }
  const lossAnalysis = [...buckets.values()]
    .map((b) => ({
      type: b.type,
      label: typeMeta[b.type].label,
      color: typeMeta[b.type].color,
      percentage: wrong.length ? Math.round((b.items.length / wrong.length) * 100) : 0,
      explanation: b.items[0]?.errorReason || '',
    }))
    .sort((a, b) => b.percentage - a.percentage)

  // 薄弱知识点（由调用方算好传入）
  const weakPoints = ctx.weakPoints || extractWeakPoints(judged)

  // 错题溯源
  const wrongQuestions = wrong.slice(0, 30).map((w) => ({
    id: w.index ? `q${w.index}` : `q_${Math.random().toString(36).slice(2, 8)}`,
    content: w.stem.slice(0, 800),
    studentAnswer: cleanStudentAnswer(w.studentAnswer),
    correctAnswer: w.standardAnswer || '（试卷未给出）',
    thinkingBlock: [w.thinkingBlock, w.errorReason].filter(Boolean).join(' | '),
  }))

  // 推荐练习（优先题库真实题目，可溯源）
  const recommendedExercises = bankHits.slice(0, 6).map((b) => ({
    id: b.id,
    content: String(b.content || '').slice(0, 800),
    type: b.question_type || '题目',
    difficulty: b.difficulty || '中等',
  }))

  // 改进计划（3 天）
  const improvementPlan = buildPlan(weakPoints, lossAnalysis, wrong)

  return {
    title: `${subject}${examType} · AI精准对比诊断报告`,
    generatedAt: new Date().toISOString(),
    scoreOverview: {
      score: Number(score) || 0,
      fullScore: Number(fullScore) || 100,
      gradeRank: gradeRank ? Number(gradeRank) : undefined,
      trend: 'stable',
      trendDelta: 0,
      percentile: 0,
    },
    lossAnalysis,
    weakPoints,
    wrongQuestions,
    improvementPlan,
    recommendedExercises,
    imageAnalysisSummary: buildSummary({ hasPaper, hasOcr, paperText, ocrText, judged, wrong, totalLost, confusion }),
    source: 'ai',
  }
}

function buildSummary({ hasPaper, hasOcr, paperText, ocrText, judged, wrong, totalLost, confusion }) {
  const lines = []
  lines.push(hasPaper
    ? `已解析标准试卷，提取到 ${judged.length} 道题目及标准答案。`
    : '未能从试卷中解析出标准题目（可能是扫描件），诊断依据主要来自答题卡内容。')
  lines.push(hasOcr
    ? `已识别学生手写答题卡，识别文本约 ${ocrText.length} 字。`
    : '未能识别到答题卡内容。')
  if (judged.length) {
    lines.push(`逐题判定：答对 ${judged.length - wrong.length} 题，答错 ${wrong.length} 题，累计失分约 ${totalLost.toFixed(1)} 分。`)
  }
  if (confusion) lines.push(`学生自述困惑：${confusion}`)
  return lines.join('\n')
}

function buildPlan(weakPoints, lossAnalysis, wrong) {
  const days = []
  const kp1 = weakPoints[0]?.name
  const kp2 = weakPoints[1]?.name
  const kp3 = weakPoints[2]?.name

  days.push({
    day: '第 1 天 · 补最核心的漏洞',
    tasks: [
      { id: 'd1t1', text: kp1 ? `精练「${kp1}」基础题 8-10 道，每题写完整步骤` : '把错题本里错得最多的知识点重做一遍', completed: false },
      { id: 'd1t2', text: '整理本次诊断中的错题，每题写清「错在哪一步」', completed: false },
      { id: 'd1t3', text: kp2 ? `预习「${kp2}」的课本例题并复述思路` : '复习本次失分最多的两类错因', completed: false },
    ],
  })
  days.push({
    day: '第 2 天 · 强化训练',
    tasks: [
      { id: 'd2t1', text: kp1 ? `专项突破「${kp1}」，重点练变式题` : '重做上次同类错题', completed: false },
      { id: 'd2t2', text: '限时训练 15 分钟，模拟考试节奏', completed: false },
      { id: 'd2t3', text: kp3 ? `练「${kp3}」的中档题 5 道` : '把失分类型里的第二类错因专项练 5 题', completed: false },
    ],
  })
  days.push({
    day: '第 3 天 · 复盘与巩固',
    tasks: [
      { id: 'd3t1', text: '重做本次全部错题，不看解析独立完成', completed: false },
      { id: 'd3t2', text: '对照解析逐题确认，找到「当时为什么会这样想」', completed: false },
      { id: 'd3t3', text: '把仍不会的题标记出来，请老师面批', completed: false },
    ],
  })
  return days
}
