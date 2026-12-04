import {
  recognizePhotoQuestionDoubao,
  isDoubaoVisionOcrConfigured,
} from '../doubaoVisionOcr.js'
import { callDeepSeekAI, extractJson, getDeepSeekConfig } from '../deepseekClient.js'
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../supabaseAdmin.js'
import { insertPhotoSearchRecord } from './photoSearchStore.js'
import {
  PHOTO_SEARCH_SYSTEM_PROMPT,
  enrichPhotoSearchResult,
  parseStructuredPhotoSearchJson,
} from './photoSearchPrompt.js'

const BANK_TABLES = [
  { table: 'teacher_question_bank', label: 'teacher' },
  { table: 'batch_question_bank', label: 'batch' },
]

function normalizeText(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .trim()
}

/** 从 OCR 文本提取用于题库检索的关键词 */
export function extractSearchKeyword(ocrText) {
  const cleaned = String(ocrText || '').replace(/\s+/g, ' ').trim()
  const segments = cleaned.match(/[\u4e00-\u9fa5a-zA-Z0-9·°²³√∫∑π]{6,}/g) || []
  const best = segments.sort((a, b) => b.length - a.length)[0]
  return (best || cleaned).slice(0, 48)
}

/**
 * 多特征提取（决策4：多特征加权检索）
 * @returns {{keyword:string, formulaTokens:string[], qno:number|null, chineseSegs:string[]}}
 */
export function extractSearchFeatures(ocrText) {
  const text = String(ocrText || '')
  const keyword = extractSearchKeyword(text)
  // 公式 token：y²=4x、f(x)、∫∑√π 等，题库 content/latex_blocks 常含
  const formulaTokens = (text.match(/[A-Za-z²³_\^][\^=+\-*/²³_]?[^\s，。；;（）()]{1,18}|[∫∑√π±×÷≤≥≠]/g) || [])
    .map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 8)
  const qnoMatch = text.match(/第\s*(\d{1,2})\s*题/)
  const chineseSegs = (text.match(/[\u4e00-\u9fa5]{2,8}/g) || []).slice(0, 8)
  return { keyword, formulaTokens, qno: qnoMatch ? Number(qnoMatch[1]) : null, chineseSegs }
}

/** 简单文本相似度（公共子串占比） */
export function textSimilarity(a, b) {
  const sa = normalizeText(a)
  const sb = normalizeText(b)
  if (!sa || !sb) return 0
  if (sa.includes(sb) || sb.includes(sa)) return Math.min(sa.length, sb.length) / Math.max(sa.length, sb.length)

  const window = 8
  let hits = 0
  const steps = Math.max(1, Math.floor((sa.length - window) / 4) + 1)
  for (let i = 0; i < sa.length - window; i += 4) {
    if (sb.includes(sa.slice(i, i + window))) hits++
  }
  return Math.min(1, hits / steps)
}

/** 多特征加权打分：文本相似度 + 公式token命中 + 中文片段命中 */
function multiFeatureScore(ocrText, row, features) {
  const base = textSimilarity(ocrText, row.content)
  const hay = [row.content, row.analysis, row.knowledge_point, row.options]
    .map((x) => (typeof x === 'string' ? x : JSON.stringify(x || ''))).join(' ')
  let bonus = 0
  for (const t of features.formulaTokens) if (hay.includes(t)) bonus += 0.05
  for (const s of features.chineseSegs) {
    if (row.knowledge_point && String(row.knowledge_point).includes(s)) bonus += 0.03
  }
  return Math.min(1, base + bonus)
}

const BANK_SELECT = 'id, content, answer, analysis, knowledge_point, subject, question_type, options, difficulty'

/**
 * GIN 全文检索（决策4：盘活 023 迁移建好的 search_text + GIN 索引）
 * supabase-js 的 .textSearch(col, kw, {config:'simple', type:'plain'})
 * 生成 PostgREST `plfts(simple).kw`，等价 to_tsvector @@ plainto_tsquery('simple', kw)。
 * 失败/无结果返回 null，由调用方降级到 ilike。
 */
async function fullTextSearch(admin, table, keyword, limit) {
  try {
    const { data, error } = await admin
      .from(table)
      .select(BANK_SELECT)
      .eq('visibility', 'public')
      .textSearch('search_text', keyword, { config: 'simple', type: 'plain' })
      .limit(limit)
    if (error) {
      console.warn('[photoSearch] GIN全文检索失败，将降级ilike', { table, message: error.message })
      return null
    }
    return data ?? []
  } catch (err) {
    console.warn('[photoSearch] GIN全文检索异常，将降级ilike', { table, message: err?.message })
    return null
  }
}

/** ilike 降级检索（全文索引缺失/无结果时使用） */
async function ilikeSearch(admin, table, keyword, limit) {
  try {
    const { data, error } = await admin
      .from(table)
      .select(BANK_SELECT)
      .eq('visibility', 'public')
      .ilike('content', `%${keyword}%`)
      .limit(limit)
    if (error) {
      console.warn('[photoSearch] ilike检索失败', { table, message: error.message })
      return []
    }
    return data ?? []
  } catch (err) {
    console.warn('[photoSearch] ilike检索异常', { table, message: err?.message })
    return []
  }
}

export async function findSimilarBankQuestions(ocrText, limit = 5) {
  if (!isSupabaseAdminConfigured()) return []

  const features = extractSearchFeatures(ocrText)
  if (features.keyword.length < 6) return []

  const admin = getSupabaseAdmin()
  const collected = []
  const searchTrace = []

  for (const { table } of BANK_TABLES) {
    // ① 优先 GIN 全文检索；无结果/失败 → ② ilike 降级
    const ftsRows = await fullTextSearch(admin, table, features.keyword, limit)
    let rows = ftsRows
    let mode = 'fts'
    if (!ftsRows || ftsRows.length === 0) {
      rows = await ilikeSearch(admin, table, features.keyword, limit)
      mode = ftsRows === null ? 'ilike-fallback' : 'ilike-empty-fts'
    }
    searchTrace.push(`${table}:${mode}(${rows.length})`)

    for (const row of rows) {
      collected.push({
        ...row,
        _table: table,
        _searchMode: mode,
        _score: multiFeatureScore(ocrText, row, features),
      })
    }
  }

  console.log('[photoSearch] 检索完成', searchTrace.join(' '))
  return collected
    .sort((a, b) => b._score - a._score)
    .slice(0, limit)
}

const SYSTEM_PROMPT = PHOTO_SEARCH_SYSTEM_PROMPT

function buildUserPrompt(ocrText, candidates) {
  const parts = [`OCR 识别文字：\n${ocrText}`]
  if (candidates.length) {
    parts.push('\n题库候选题（优先选用最匹配者）：')
    candidates.forEach((q, i) => {
      parts.push(
        `\n[${i + 1}] id=${q.id} table=${q._table} 相似度=${(q._score * 100).toFixed(0)}%\n题干：${q.content}\n答案：${q.answer || '无'}\n解析：${q.analysis || '无'}\n知识点：${q.knowledge_point || '无'}`,
      )
    })
  }
  return parts.join('\n')
}

function mapBankHit(best, ocrText, candidates = []) {
  const kp = best.knowledge_point
    ? String(best.knowledge_point)
        .split(/[,，;；]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  return enrichPhotoSearchResult(
    {
      ocrText,
      question: best.content || ocrText,
      answer: best.answer || '暂无',
      analysis: best.analysis || '暂无',
      knowledgePoints: kp,
      source: 'bank',
      bankQuestionId: String(best.id),
      bankTable: best._table,
      matchedQuestion: {
        id: best.id,
        content: best.content,
        answer: best.answer,
        analysis: best.analysis,
        knowledge_point: best.knowledge_point,
        subject: best.subject,
        question_type: best.question_type,
        table: best._table,
      },
      similarity: best._score,
    },
    candidates.length ? candidates : [best],
  )
}

async function solveWithDeepSeek(ocrText, candidates) {
  const cfg = getDeepSeekConfig()
  if (!cfg.hasApiKey) {
    const best = candidates[0]
    if (best && best._score >= 0.35) return mapBankHit(best, ocrText)
    return {
      ocrText,
      question: ocrText,
      answer: '请配置 DEEPSEEK_API_KEY 后获取 AI 解答',
      analysis: '当前环境未配置 DeepSeek，无法在题库未命中时自动生成解析。',
      knowledgePoints: [],
      source: 'ai',
      bankQuestionId: null,
      bankTable: null,
      matchedQuestion: null,
      similarity: 0,
      isMockFallback: true,
    }
  }

  const raw = await callDeepSeekAI(SYSTEM_PROMPT, buildUserPrompt(ocrText, candidates), {
    label: 'PhotoSearch',
    timeoutMs: 55000,
  })

  let parsed
  try {
    parsed = JSON.parse(extractJson(raw))
  } catch {
    parsed = {
      question: ocrText,
      answer: raw.slice(0, 500),
      stepSolution: '',
      knowledgePoints: [],
      source: 'ai',
    }
  }

  return parseStructuredPhotoSearchJson(parsed, ocrText, candidates)
}

async function runPhotoSearchViaOrchestrator({ userId, imageBase64, imageName, clientOcrText, editedOcrText }) {
  const base = (
    process.env.TEACHER_API_URL ||
    process.env.VITE_TEACHER_API_URL ||
    'https://api.huqiyunshiai.online'
  ).replace(/\/$/, '')

  const response = await fetch(`${base}/api/ai/orchestrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      taskType: 'photo-search',
      input: { userId, imageBase64, imageName, clientOcrText, editedOcrText },
    }),
    signal: AbortSignal.timeout(120000),
  })

  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('拍照搜题编排 API 返回非 JSON')
  }

  if (!response.ok || !data.success) {
    throw new Error(data.error || data.message || `编排 API HTTP ${response.status}`)
  }

  return { ...data.result, orchestrated: true, meta: data.meta }
}

/**
 * 拍照搜题主流程：优先 teacher-api 多 AI 编排，失败则单 AI 降级
 */
export async function runPhotoSearch({ userId, imageBase64, imageName, clientOcrText, editedOcrText }) {
  const preOcr = (clientOcrText || editedOcrText || '').trim()
  if (!preOcr && !imageBase64?.trim()) {
    throw new Error('请上传题目图片')
  }

  if (process.env.USE_AI_ORCHESTRATOR !== 'false') {
    try {
      const orchestrated = await runPhotoSearchViaOrchestrator({
        userId,
        imageBase64,
        imageName,
        clientOcrText,
        editedOcrText,
      })
      let historyId = null
      try {
        const row = await insertPhotoSearchRecord({
          userId,
          imageName: imageName || 'photo.jpg',
          ocrText: orchestrated.ocrText,
          question: orchestrated.question,
          answer: orchestrated.answer,
          analysis: orchestrated.analysis,
          knowledgePoints: orchestrated.knowledgePoints,
          source: orchestrated.source,
          bankQuestionId: orchestrated.bankQuestionId,
          bankTable: orchestrated.bankTable ?? null,
          matchedQuestion: orchestrated.matchedQuestion ?? null,
        })
        historyId = row?.id ?? null
      } catch (err) {
        console.warn('[photoSearch] 历史记录保存失败', err)
      }
      return { ...orchestrated, historyId }
    } catch (orchErr) {
      console.warn('[photoSearch] 多 AI 编排失败，降级单 AI 模式', {
        message: orchErr instanceof Error ? orchErr.message : String(orchErr),
      })
    }
  }

  if (!isDoubaoVisionOcrConfigured()) {
    throw new Error('豆包视觉 OCR 未配置，请设置 DOUBAO_API_KEY 与 DOUBAO_VISION_MODEL')
  }

  let ocrText
  try {
    ocrText = await recognizePhotoQuestionDoubao(imageBase64, {
      fileName: imageName || 'photo.jpg',
    })
  } catch (ocrErr) {
    // OCR 服务调用失败（网络/认证等），归为识别失败
    console.error('[photoSearch] OCR 调用异常', ocrErr)
    throw Object.assign(new Error('图片字迹模糊无法识别，请重新拍照或选择更清晰的图片'), {
      searchStatus: 'blurry',
    })
  }

  if (normalizeText(ocrText).length < 8) {
    // OCR 返回文字过少 → 模糊
    throw Object.assign(new Error('图片字迹模糊无法识别，请重新拍照或选择更清晰的图片'), {
      searchStatus: 'blurry',
    })
  }

  const candidates = await findSimilarBankQuestions(ocrText)
  const best = candidates[0]

  let result
  if (best && best._score >= 0.55) {
    // 题库直接命中 → success
    result = { ...mapBankHit(best, ocrText, candidates), searchStatus: 'success' }
  } else {
    // AI 兜底
    const aiResult = await solveWithDeepSeek(ocrText, candidates)

    if (aiResult.isMockFallback && (!best || best._score < 0.35)) {
      // 题库无命中 + AI 不可用 → no_match
      result = { ...aiResult, searchStatus: 'no_match' }
    } else {
      result = { ...aiResult, searchStatus: 'success' }
    }
  }

  let historyId = null
  try {
    const row = await insertPhotoSearchRecord({
      userId,
      imageName: imageName || 'photo.jpg',
      ocrText: result.ocrText,
      question: result.question,
      answer: result.answer,
      analysis: result.analysis,
      knowledgePoints: result.knowledgePoints,
      source: result.source,
      bankQuestionId: result.bankQuestionId,
      bankTable: result.bankTable,
      matchedQuestion: result.matchedQuestion,
    })
    historyId = row?.id ?? null
  } catch (err) {
    console.warn('[photoSearch] 历史记录保存失败', err)
  }

  return { ...result, historyId }
}
