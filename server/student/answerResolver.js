/**
 * 试卷答案获取与同题匹配
 *
 * 答案来源优先级（用户要求）：
 *   1. 学生上传的答案文件（学生自己录入或上传的标准答案）
 *   2. 试卷库（paper 表）同一份试卷的答案 —— 按题号对齐
 *   3. 题库（teacher_question_bank）中的同一道题 —— 题干相似度匹配
 *   4. 都没有 → 标记 needConfirm，不强行判分
 */
import { createServiceRoleClient, isSupabaseAdminConfigured } from '../supabaseAdmin.js'

/* ---------------------------------------------------------------- 文本归一化 */

/** 去掉公式标记、空白与常见噪声，用于题干比对 */
export function normalizeStem(text) {
  return String(text || '')
    .replace(/\$[^$]*\$/g, '')       // 行内公式
    .replace(/\$\$[^$]*\$\$/g, '')     // 块公式
    .replace(/\\\[.*?\\\]/gs, '')     // \[ \]
    .replace(/\\\((.*?)\\\)/gs, '')    // \( \)
    .replace(/（\s*\d+\s*分）?/g, '') // 分数标注
    .replace(/[\s　]/g, '')
    .replace(/[，。；：？！（）()【】""''、,.:;?!]/g, '')
    .toLowerCase()
}

/** 提取题干中的中文实词（公式丢失后仍可用的语义指纹） */
export function stemFingerprint(text) {
  const norm = normalizeStem(text)
  // 连续中文串
  const cn = norm.match(/[一-龥]{2,}/g) || []
  return cn.join('|')
}

/* ---------------------------------------------------------------- 相似度 */

/** 中文 bigram 的 Jaccard 相似度 */
export function bigramSimilarity(a, b) {
  const grams = (s) => {
    const out = new Set()
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
    return out
  }
  const ga = grams(a)
  const gb = grams(b)
  if (!ga.size || !gb.size) return 0
  let inter = 0
  for (const g of ga) if (gb.has(g)) inter++
  return inter / (ga.size + gb.size - inter)
}

/** 题干综合相似度：语义指纹 + 数字特征 */
export function stemSimilarity(q, cand) {
  const fpScore = bigramSimilarity(stemFingerprint(q), stemFingerprint(cand))
  const numScore = bigramSimilarity(
    String(q).replace(/[^0-9]/g, ''),
    String(cand).replace(/[^0-9]/g, ''),
  )
  return fpScore * 0.75 + numScore * 0.25
}

/* ---------------------------------------------------------------- 答案抽取 */

/**
 * 表格型答案解析（教辅 PDF 最常见的答案格式）
 *
 * PDF 文本提取后，表格的每一行会被拼成一行：
 *   "题号12345678"      ← 题号标记 + 连续题号
 *   "答案ADCBADCA"      ← 答案标记 + 答案串
 *   "题号91011" / "答案BCABDACD"
 *
 * 两个难点：
 *   ① 题号可能是两位数（"题号121314" → 12,13,14），单字符切分会错
 *      → 用「题号必须连续递增」这一约束反推切分点
 *   ② 多选题答案长度不定（2 或 3 个字母）
 *      → 用「组内字母不重复且升序」+ 回溯求解；解不唯一或无解就跳过（不误配）
 *
 * 早先只用行内正则匹配，会把评分说明里的「1．本解答给出…」误当成答案（实测踩过）
 */
export function parseAnswerTable(text) {
  const out = {}
  if (!text) return out
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\s+/g, ''))
    .filter(Boolean)

  /** 把 "12345678" 切成连续递增的题号列表；无解返回 null */
  function splitConsecutive(digits) {
    const n = digits.length
    // 题号个数 = 答案个数未知，先枚举所有可能个数
    for (let cnt = 1; cnt <= n; cnt++) {
      // 至少 cnt 位，最长 2 位/题
      const res = []
      let idx = 0
      let ok = true
      for (let k = 0; k < cnt; k++) {
        // 优先取 1 位，但要让后面还能取完
        let took = false
        for (const len of [1, 2]) {
          if (idx + len > n) continue
          const v = Number(digits.slice(idx, idx + len))
          if (digits[idx] === '0') continue
          // 剩余位数必须够
          const remainDigits = n - (idx + len)
          const remainSlots = cnt - k - 1
          if (remainDigits < remainSlots || remainDigits > remainSlots * 2) continue
          // 连续性：首个不限，后续必须严格 +1
          if (res.length && v !== res[res.length - 1] + 1) continue
          res.push(v)
          idx += len
          took = true
          break
        }
        if (!took) { ok = false; break }
      }
      if (ok && idx === n) return res
    }
    return null
  }

  /** 把答案串切成 n 组（多选题用回溯 + 升序约束） */
  function splitAnswers(raw, n) {
    if (!raw) return null
    if (raw.length === n) return raw.split('')
    if (n <= 0) return null
    const res = []
    const dfs = (i, remain) => {
      if (remain === 0) return i === raw.length
      for (let len = 2; len <= 3; len++) {
        if (i + len > raw.length) break
        const g = raw.slice(i, i + len)
        if (!/^[A-H]{2,3}$/i.test(g)) continue
        const up = g.toUpperCase()
        if (up.split('').sort().join('') !== up) continue // 必须升序
        if (new Set(up).size !== up.length) continue // 组内不重复
        res.push(up)
        if (dfs(i + len, remain - 1)) return true
        res.pop()
      }
      return false
    }
    if (dfs(0, n)) return res.slice()
    return null
  }

  for (let i = 0; i < lines.length; i++) {
    const mNo = lines[i].match(/^题号(\d+)$/)
    if (!mNo) continue
    const nos = splitConsecutive(mNo[1])
    if (!nos || !nos.length) continue

    const mAns = (lines[i + 1] || '').match(/^答案([A-Za-z0-9]+)$/)
    if (!mAns) continue
    const ansRaw = mAns[1]

    // 答案个数必须与题号个数一致才采用（宁可缺失也不误配）
    let ans
    if (ansRaw.length === nos.length) {
      ans = ansRaw.split('')
    } else if (/^[A-H]+$/i.test(ansRaw)) {
      ans = splitAnswers(ansRaw, nos.length)
    } else {
      continue
    }
    if (!ans || ans.length !== nos.length) continue

    for (let x = 0; x < nos.length; x++) {
      const no = nos[x]
      if (out[no] === undefined) {
        out[no] = String(ans[x]).toUpperCase().replace(/[Ａ-Ｈ]/g, (c) =>
          String.fromCharCode(c.charCodeAt(0) - 0xFEE0),
        )
      }
    }
  }
  return out
}

/**
 * 从各种答案文本里解析出 { 题号: 答案 }
 * 支持：
 *   "1.A 2.B 3.C" / "1．A" / "1. A" / "1）A" / 每行一题 / 表格
 */
export function parseAnswerText(text) {
  const out = {}
  if (!text) return out
  const s = String(text).replace(/\r/g, '\n')
  // 形如 1.A 2.B 或 1．A 或 1、A
  const re = /(?:^|[\s,，;；|])([1-9]\d{0,2})\s*[.．、)）:：]?\s*([A-HＡ-Ｈ]{1,4}|[（(]?[A-HＡ-Ｈ]{1,4}[）)]?|[-—]?\d+(?:\.\d+)?|√\S+?|无解|不存在|任意|实数)\b/g
  let m
  while ((m = re.exec(s)) !== null) {
    const no = Number(m[1])
    let ans = String(m[2]).trim()
    ans = ans.replace(/[（()）]/g, '')
    if (ans && out[no] === undefined) out[no] = ans
  }
  return out
}

/** 从答案 PDF/DOCX 文本里解析（兼容题号后直接跟答案） */
export function parseAnswerLines(text) {
  const out = {}
  const lines = String(text || '').split('\n')
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    // 形如 "1.A" "1. A" "1、A" "1．A"
    const m = t.match(/^([1-9]\d{0,2})\s*[.．、)）:：]?\s*([A-HＡ-Ｈ]{1,4})\s*$/i)
    if (m) {
      const no = Number(m[1])
      if (out[no] === undefined) out[no] = m[2].toUpperCase().replace(/[Ａ-Ｈ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    }
  }
  return { ...parseAnswerText(text), ...out }
}

/* ---------------------------------------------------------------- 试卷库答案 */

/**
 * 从试卷库（paper 表）找同一份试卷的答案文件
 * @returns {{paperRow, answerMap}|null}
 */
export async function findPaperAnswerFromLibrary({
  title = '',
  subject = '数学',
  grade = '',
  area = '',
  examYear = 0,
  fileUrl = '',
} = {}) {
  if (!isSupabaseAdminConfigured()) return null
  const admin = createServiceRoleClient()

  // 1) 先按文件 URL 精确匹配（学生上传的就是这份卷）
  if (fileUrl) {
    const { data: byUrl } = await admin
      .from('paper')
      .select('*')
      .eq('file_url', fileUrl)
      .limit(1)
    if (byUrl?.length) {
      const row = byUrl[0]
      return { paperRow: row, answerMap: await loadPaperAnswers(row) }
    }
  }

  // 2) 按标题 + 学科匹配
  const cleanTitle = String(title).replace(/[（(].*?[）)]/g, '').trim()
  if (!cleanTitle) return null

  let q = admin.from('paper').select('*').eq('subject', subject)
  if (grade) q = q.eq('grade', grade)
  if (area) q = q.eq('area', area)
  if (examYear) q = q.eq('exam_year', examYear)
  const { data } = await q.limit(50)
  if (!data?.length) return null

  const target = normalizeStem(cleanTitle)
  let best = null
  let bestScore = 0
  for (const row of data) {
    const s = stemSimilarity(cleanTitle, row.title || '')
    if (s > bestScore) {
      bestScore = s
      best = row
    }
  }
  if (!best || bestScore < 0.45) return null
  return { paperRow: best, answerMap: await loadPaperAnswers(best) }
}

/** 从 paper 表里读答案文件并解析（答案版文件通常同名含"解析"） */
async function loadPaperAnswers(paperRow) {
  const files = []
  for (const key of ['answer_file_url', 'analysis_file_url']) {
    if (paperRow?.[key]) files.push(paperRow[key])
  }
  if (!files.length && paperRow?.tags?.length) {
    for (const t of paperRow.tags) {
      if (typeof t === 'string' && /^https?:/.test(t)) files.push(t)
    }
  }
  if (!files.length) return {}

  const answerMap = {}
  for (const url of files) {
    try {
      const text = await fetchTextFromUrl(url)
      const parsed = parseAnswerLines(text)
      for (const [k, v] of Object.entries(parsed)) {
        if (answerMap[k] === undefined) answerMap[k] = v
      }
    } catch (err) {
      console.warn('[answerResolver] 读取答案文件失败:', url, err?.message)
    }
  }
  return answerMap
}

async function fetchTextFromUrl(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const name = (url.split('/').pop() || '').toLowerCase()
  if (name.endsWith('.txt') || name.endsWith('.md')) return buf.toString('utf8')
  if (name.endsWith('.docx')) {
    const { extractTextFromDocxBuffer } = await import('./docxTextExtract.js')
    return extractTextFromDocxBuffer(buf)
  }
  return buf.toString('utf8')
}

/* ---------------------------------------------------------------- 题库同题匹配 */

/**
 * 在题库里找同一道题的答案与解析
 * @param {Array} questions 待匹配题目 [{no, stem, options}]
 * @returns {Map<题号, {questionId, answer, analysis, knowledgePoint, topic, difficulty, score}>}
 */
export async function matchQuestionsInBank(questions, { subject = '数学', limit = 60 } = {}) {
  const result = new Map()
  if (!isSupabaseAdminConfigured() || !questions?.length) return result

  const admin = createServiceRoleClient()
  const { data } = await admin
    .from('teacher_question_bank')
    .select('id, content, options, answer, analysis, knowledge_point, topic_tag, topic_group, difficulty, subject, question_type')
    .eq('subject', subject)
    .limit(limit * 12)
  if (!data?.length) return result

  for (const q of questions) {
    if (!q?.stem) continue
    let best = null
    let bestScore = 0
    for (const cand of data) {
      const s = stemSimilarity(q.stem, cand.content || '')
      if (s > bestScore) {
        bestScore = s
        best = cand
      }
    }
    // 阈值：题干文字高度重合才算同题
    if (best && bestScore >= 0.62) {
      result.set(q.no, {
        questionId: best.id,
        answer: (best.answer || '').trim(),
        analysis: (best.analysis || '').trim(),
        knowledgePoint: (best.knowledge_point || best.topic_tag || '').trim(),
        topic: (best.topic_tag || best.topic_group || '').trim(),
        difficulty: best.difficulty || '',
        score: 0,
        similarity: Math.round(bestScore * 100) / 100,
        source: '题库同题匹配',
      })
    }
  }
  return result
}

/**
 * 汇总答案来源（按优先级）
 * @param {Array} questions [{no, stem, options, uploadedAnswer}]
 * @returns {{answers: Map, sources: Map, unresolved: Array}}
 */
export async function resolveAnswers(questions, ctx = {}) {
  const answers = new Map()
  const sources = new Map()
  const unresolved = []

  // 1) 学生上传的答案
  for (const q of questions) {
    const a = q.uploadedAnswer
    if (a && String(a).trim()) {
      answers.set(q.no, { answer: String(a).trim(), source: '学生上传答案' })
      sources.set(q.no, '学生上传答案')
    }
  }

  // 2) 试卷库
  if (!ctx.paperAnswerMap) {
    const lib = await findPaperAnswerFromLibrary(ctx)
    if (lib) {
      ctx.paperAnswerMap = lib.answerMap
      ctx.paperRow = lib.paperRow
    }
  }
  if (ctx.paperAnswerMap) {
    for (const q of questions) {
      if (answers.has(q.no)) continue
      const a = ctx.paperAnswerMap[q.no]
      if (a) {
        answers.set(q.no, { answer: a, source: '试卷库原卷答案' })
        sources.set(q.no, '试卷库原卷答案')
      }
    }
  }

  // 3) 题库同题匹配
  const need = questions.filter((q) => !answers.has(q.no))
  if (need.length) {
    const matched = await matchQuestionsInBank(need, ctx)
    for (const [no, m] of matched) {
      answers.set(no, { answer: m.answer, source: m.source, match: m })
      sources.set(no, m.source)
    }
  }

  // 4) 仍无答案
  for (const q of questions) {
    if (!answers.has(q.no) || !answers.get(q.no).answer) {
      unresolved.push(q.no)
    }
  }

  return { answers, sources, unresolved }
}
