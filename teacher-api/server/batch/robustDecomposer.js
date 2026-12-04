/**
 * 批量拆题 · 稳健拆题核心
 * 单一入口 forceDecomposeAndInsert：DeepSeek 拆题 → 清洗解析 → 标准化 → SERVICE_ROLE 入库
 */
import { callDeepSeekAI, DeepSeekApiError } from '../deepseekClient.js'
import { createServiceRoleClient, getSupabaseAdmin } from '../supabaseAdmin.js'
import { filterCompliantRows, stripDarkInlineImages } from './questionComplianceGuard.js'
import {
  backupPrompt,
  BATCH_SYSTEM_PROMPT,
  buildBatchSplitPrompt,
  parseBatchSplitAiResponse,
} from './batchPrompt.js'
import { countQuestionMarkers } from './batchChunker.js'
import {
  COMPLETE_EXTRACTION_RULE,
  FORMULA_PLACEHOLDER,
  IMAGE_PLACEHOLDER_RULE,
  JSON_EXAMPLE_WITH_LATEX,
  LATEX_STRICT_RULE,
} from './batchQualityPrompts.js'
import { filterCompleteQuestions } from './questionCompleteness.js'
import { normalizeQuestionsBatch, normalizeQuestionType } from './questionNormalizer.js'
import { repairJSON } from './jsonRepairEngine.js'
import { countBatchQuestionsInBank } from './batchTaskStore.js'
import { replaceDslBlocks } from '../paperTools/dslRenderer.js'
import {
  analyzeCoverage,
  buildSupplementChunks,
  extractExpectedNumbers,
  mergeByQuestionNumber,
  COVERAGE_CONFIG,
} from './questionCoverageGuard.js'

const BANK = 'batch_question_bank'
const TASKS = 'batch_decompose_tasks'

const PRIMARY_MODEL = process.env.DEEPSEEK_BATCH_PRIMARY_MODEL
  || (String(process.env.DEEPSEEK_MODEL || '').includes('flash') ? 'deepseek-chat' : (process.env.DEEPSEEK_MODEL || 'deepseek-chat'))
let BACKUP_MODEL = process.env.DEEPSEEK_BATCH_MODEL || 'deepseek-v4-flash'
if (BACKUP_MODEL === PRIMARY_MODEL) {
  BACKUP_MODEL = PRIMARY_MODEL.includes('flash') ? 'deepseek-chat' : 'deepseek-v4-flash'
}

const MAX_TOKENS = Number(process.env.DEEPSEEK_BATCH_MAX_TOKENS || 8192)
const AI_TIMEOUT_MS = Number(process.env.DEEPSEEK_BATCH_TIMEOUT_MS || 120000)
const MIN_MEANINGFUL_CHUNK = Number(process.env.BATCH_MIN_CHUNK_LEN || 150)
const DECOMPOSE_MAX_RETRIES = Number(process.env.BATCH_DECOMPOSE_RETRIES || 3)
const EXTRACT_TEMPERATURE = Number(process.env.DEEPSEEK_BATCH_TEMPERATURE || 0.15)

const ROBUST_SYSTEM_PROMPT = `你是一个专业的题目解析器。只输出 JSON 数组，不输出任何其它内容。

【最高优先级：题目完整性】
- 一道大题 = 一个 JSON 对象，无论包含多少子问题(1)(2)(3)…都不拆分
- 独立大题编号：1. 2. 3. …（"数字+."开头是新大题）
- 大题内子问题：(1) (2) (3) 或 ① ② ③ — 这些属于同一道大题
- 示例：「1. 已知… (1)求… (2)证明…」→ 1个对象，不要拆成2个

${COMPLETE_EXTRACTION_RULE}

${LATEX_STRICT_RULE}

文本中的 ${FORMULA_PLACEHOLDER} 标记代表 MathType 公式占位符。你必须根据上下文推断公式内容并替换为 LaTeX，禁止保留 ${FORMULA_PLACEHOLDER} 标记本身。

${IMAGE_PLACEHOLDER_RULE}`

function buildRobustUserPrompt(text, expectedCount = 0) {
  const countHint = expectedCount > 0
    ? `\n本片段约含 ${expectedCount} 道大题（题号 1. 2. 3. …）。注意：每道大题可能有多个子问题(1)(2)(3)，这些子问题必须放在同一个JSON对象中，不要拆分。JSON数组长度应等于独立大题数量（${expectedCount}个），禁止将子问题拆成多道题。\n`
    : '\n注意：每道大题可能包含多个子问题(1)(2)(3)，这些子问题属于同一道大题，必须放在同一个JSON对象中。禁止按子问题编号拆分。\n'

  return `你是一个专业的题目解析器。请将以下文本中的题目逐题完整提取，返回一个严格的JSON数组。
${countHint}
${COMPLETE_EXTRACTION_RULE}

文本中的 ${FORMULA_PLACEHOLDER} 标记代表原始文档的公式占位符。你必须根据上下文推断每个 ${FORMULA_PLACEHOLDER} 的实际公式内容，并替换为标准 LaTeX 格式。禁止在输出中保留 ${FORMULA_PLACEHOLDER} 标记。

${LATEX_STRICT_RULE}

${IMAGE_PLACEHOLDER_RULE}

每道题必须包含：content(完整题干，含所有子问题), answer(答案), analysis(解析), question_type, difficulty, knowledge_point。
选择题必须包含 options 数组，每项为 "A. 完整选项文字" 格式。
不要输出任何其他文字，不要用markdown代码块包裹。
文本中只要有题号或题干内容，禁止返回空数组 []。

【重要】如果文本中一道大题包含(1)(2)(3)子问题，所有子问题必须在同一个对象的content字段中，不要拆成多个对象。

JSON 格式示例：
${JSON_EXAMPLE_WITH_LATEX}

待处理文本：
${text}`
}

function buildMandatoryUserPrompt(text, expectedCount = 0) {
  return `【强制提取模式 - 禁止返回空数组】
以下文本来自试卷，一定包含题目。你必须输出至少 ${Math.max(1, expectedCount || 1)} 道题的 JSON 数组。
禁止返回 []。即使含 ${FORMULA_PLACEHOLDER} 占位符，也必须输出完整题目并用 LaTeX 推断公式。
每道题含 content、answer、analysis、question_type、difficulty、knowledge_point；选择题含 options。

文本：
${text}`
}

function buildFragmentUserPrompt(text) {
  return `你是一个专业的题目解析器。以下文本是试卷 OCR/PDF 提取后的**片段**，可能只有半道题、续篇、页眉页脚或答案区。请尽可能从中提取完整题目；若确实无任何题目信息，返回空数组[]。

文本中的 ${FORMULA_PLACEHOLDER} 标记代表原始文档的公式占位符。你必须根据上下文推断每个 ${FORMULA_PLACEHOLDER} 的实际公式内容，并替换为标准 LaTeX 格式。禁止在输出中保留 ${FORMULA_PLACEHOLDER} 标记。

${LATEX_STRICT_RULE}

${IMAGE_PLACEHOLDER_RULE}

每道题必须包含：content, answer, analysis, question_type, difficulty, knowledge_point。
只输出 JSON 数组，不要 markdown 代码块。

JSON 格式示例：
${JSON_EXAMPLE_WITH_LATEX}

文本片段：
${text}`
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 极短且无题号标记的块，多为 PDF 切分噪声 */
export function isLikelyNonQuestionFragment(text) {
  const s = String(text ?? '').trim()
  if (!s) return true
  if (s.length >= 280) return false
  if (countQuestionMarkers(s) >= 1) return false
  if (s.length < MIN_MEANINGFUL_CHUNK) return true
  if (/^\[?(答案|解析|参考答案|考点)/.test(s)) return true
  if (/^第\s*\d+\s*页/.test(s)) return true
  return false
}

/** 移除 markdown 代码块标记，提取第一个 '[' 到最后一个 ']' */
export function cleanAiResponseString(raw) {
  let s = String(raw ?? '').trim()
  s = s.replace(/```json\s*/gi, '').replace(/```JSON\s*/gi, '').replace(/```\s*/g, '')
  const first = s.indexOf('[')
  const last = s.lastIndexOf(']')
  if (first === -1 || last === -1 || last <= first) {
    return { cleaned: s, arraySlice: null }
  }
  return { cleaned: s, arraySlice: s.slice(first, last + 1) }
}

/** JSON 解析：jsonRepairEngine 终极修复 */
export function parseJsonArrayWithFallback(jsonStr) {
  const str = String(jsonStr ?? '').trim()
  if (!str) return []

  try {
    const parsed = repairJSON(str)
    return coerceToQuestionArray(parsed)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 尝试从错误消息中提取失败位置
    const posMatch = msg.match(/position\s*(\d+)/i)
    const errorPosition = posMatch ? Number(posMatch[1]) : 3448
    const ctxStart = Math.max(0, errorPosition - 200)
    const ctxEnd = Math.min(str.length, errorPosition + 200)
    const errorContext = str.slice(ctxStart, ctxEnd)
    const pointer = ' '.repeat(Math.min(200, errorPosition - ctxStart)) + '▲ HERE (pos ' + errorPosition + ')'

    console.error('[robustDecomposer] repairJSON 失败', {
      message: msg,
      totalLength: str.length,
      errorPosition,
      previewHead: str.slice(0, 300),
      previewTail: str.slice(Math.max(0, str.length - 300)),
      errorContext: errorContext,
      errorPointer: pointer,
    })
    const wrapped = new Error(`拆题 JSON 解析失败: ${msg} [位置${errorPosition}/${str.length}，上下文: ${errorContext.slice(0, 100)}...]`)
    wrapped.cause = err
    wrapped.rawPreview = str.slice(0, 1000)
    throw wrapped
  }
}

function coerceToQuestionArray(parsed) {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object') {
    for (const key of ['questions', 'data', 'items', 'result', 'list']) {
      if (Array.isArray(parsed[key])) return parsed[key]
    }
  }
  return []
}

function normalizeBankInsertRow(q, batchId, teacherId, itemId, fallbackIndex, taskMeta = {}) {
  const sortOrder = Number.isFinite(Number(q?.sort_order))
    ? Math.max(1, Number(q.sort_order))
    : fallbackIndex + 1

  const VALID_DIFFICULTY = new Set(['基础', '中等', '拔高'])

  const questionType = normalizeQuestionType(q) || '应用题'

  let difficulty = String(q?.difficulty ?? '').trim() || '中等'
  if (/拔高|困难|难/.test(difficulty)) difficulty = '拔高'
  else if (/基础|简单|易/.test(difficulty)) difficulty = '基础'
  else if (!VALID_DIFFICULTY.has(difficulty)) difficulty = '中等'

  const optionsRaw = q?.options ?? q?.choices ?? []
  const options = Array.isArray(optionsRaw)
    ? optionsRaw.map((o) => String(o ?? '').trim()).filter(Boolean)
    : []

  const latexRaw = q?.latex_blocks ?? q?.latexBlocks ?? []
  const latexBlocks = Array.isArray(latexRaw)
    ? latexRaw.map((b) => String(b ?? '').trim()).filter(Boolean)
    : []

  const tagsRaw = q?.tags ?? []
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => String(t ?? '').trim()).filter(Boolean)
    : []

  return {
    batch_id: batchId,
    teacher_id: teacherId,
    item_id: itemId ?? null,
    subject: String(q?.subject ?? taskMeta.subject ?? '').trim() || '数学',
    grade: String(q?.grade ?? taskMeta.grade ?? '').trim() || '八年级',
    knowledge_point: String(q?.knowledge_point ?? q?.knowledgePoint ?? '').trim() || '未分类',
    question_type: questionType,
    difficulty,
    content: String(q?.content ?? q?.question ?? q?.title ?? '').trim() || `题目 ${sortOrder}`,
    options,
    answer: String(q?.answer ?? q?.correct_answer ?? '').trim() || '暂无',
    analysis: String(q?.analysis ?? q?.explanation ?? '').trim() || '暂无',
    geometry_desc: String(q?.geometry_desc ?? q?.geometryDesc ?? '').trim() || '',
    latex_blocks: latexBlocks,
    source: '批量拆题',
    tags,
    sort_order: sortOrder,
    question_number: String(q?.question_number ?? q?.questionNumber ?? sortOrder),
  }
}

async function callDecomposeAi(text, model, label, promptMode = 'primary') {
  const expectedCount = countQuestionMarkers(text)
  let userPrompt
  if (promptMode === 'fragment') {
    userPrompt = buildFragmentUserPrompt(text)
  } else if (promptMode === 'mandatory') {
    userPrompt = buildMandatoryUserPrompt(text, expectedCount)
  } else {
    userPrompt = buildRobustUserPrompt(text, expectedCount)
  }

  console.log('[robustDecomposer] 调用 DeepSeek', {
    model,
    label,
    textLength: text.length,
    promptMode,
    expectedCount,
    timeoutMs: AI_TIMEOUT_MS,
  })

  const rawResponse = await callDeepSeekAI(ROBUST_SYSTEM_PROMPT, userPrompt, {
    model,
    maxTokens: MAX_TOKENS,
    timeoutMs: AI_TIMEOUT_MS,
    temperature: EXTRACT_TEMPERATURE,
    label,
  })

  console.log('[robustDecomposer] 原始 AI 返回', {
    model,
    label,
    promptMode,
    length: String(rawResponse ?? '').length,
    preview: String(rawResponse ?? '').slice(0, 500),
    full: rawResponse,
  })

  return rawResponse
}

function parseAiResponse(rawResponse, model, retry, promptMode) {
  const { cleaned, arraySlice } = cleanAiResponseString(rawResponse)
  console.log('[robustDecomposer] 清洗后字符串', {
    model,
    retry,
    promptMode,
    cleanedLength: cleaned.length,
    arraySliceLength: arraySlice?.length ?? 0,
    arrayPreview: arraySlice?.slice(0, 500) ?? cleaned.slice(0, 500),
  })

  if (!arraySlice) {
    return { rawArray: [], error: new Error('清洗后未找到 JSON 数组边界') }
  }

  const rawArray = parseJsonArrayWithFallback(arraySlice)
  console.log('[robustDecomposer] 解析后题目数', {
    model,
    retry,
    promptMode,
    parsedCount: rawArray.length,
    firstQuestionPreview: rawArray[0] ? JSON.stringify(rawArray[0]).slice(0, 300) : '(空)',
  })

  return { rawArray }
}

/** 空数组时的备用：legacy batchPrompt 解析链路 */
async function decomposeWithLegacyPrompt(text, taskMeta) {
  const meta = {
    subject: taskMeta.subject || '数学',
    grade: taskMeta.grade || '八年级',
    estimatedQuestions: countQuestionMarkers(text),
  }
  const models = [PRIMARY_MODEL, BACKUP_MODEL].filter((m, i, a) => a.indexOf(m) === i)

  for (const model of models) {
    for (const useBackup of [false, true]) {
      const prompt = useBackup ? backupPrompt(text, meta) : buildBatchSplitPrompt(text, meta)
      const label = useBackup ? 'legacy-backup' : 'legacy-primary'
      try {
        console.log('[robustDecomposer] legacy prompt 回退', { model, label, textLength: text.length })
        const aiResponse = await callDeepSeekAI(BATCH_SYSTEM_PROMPT, prompt, {
          model,
          maxTokens: MAX_TOKENS,
          timeoutMs: AI_TIMEOUT_MS,
          temperature: EXTRACT_TEMPERATURE,
          label: `robust-${label}`,
        })
        const parsed = await parseBatchSplitAiResponse(aiResponse, meta, 0)
        if (parsed.questions?.length) {
          return { rawArray: parsed.questions, model, fragmentMode: label }
        }
      } catch (err) {
        console.warn('[robustDecomposer] legacy prompt 失败', {
          model,
          label,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      await sleep(1000)
    }
  }

  return { rawArray: [], model: null, fragmentMode: 'legacy-failed' }
}

async function tryDecomposeOnce(text, model, label, promptMode, retry) {
  const rawResponse = await callDecomposeAi(text, model, label, promptMode)
  const { rawArray, error } = parseAiResponse(rawResponse, model, retry, promptMode)
  if (error) return { ok: false, error }
  if (rawArray.length > 0) {
    return { ok: true, rawArray, model, promptMode }
  }
  return { ok: false, error: new Error('AI 返回空数组') }
}

async function _decomposeWithModelsRaw(text, taskMeta = {}) {
  const models = [
    { model: PRIMARY_MODEL, label: 'robust-decompose-primary' },
    { model: BACKUP_MODEL, label: 'robust-decompose-backup' },
  ]
  const uniqueModels = models.filter((m, i, arr) => arr.findIndex((x) => x.model === m.model) === i)
  const markerCount = countQuestionMarkers(text)
  const hasQuestions = markerCount >= 1 || text.length >= 300

  let lastError = null

  // prompt 模式顺序：标准 → 强制（有题号时）→ 片段（仅噪声块）
  const promptModes = hasQuestions
    ? ['primary', 'mandatory']
    : (isLikelyNonQuestionFragment(text) ? ['primary', 'fragment'] : ['primary', 'mandatory'])

  for (let retry = 0; retry < DECOMPOSE_MAX_RETRIES; retry++) {
    if (retry > 0) {
      const delayMs = 2000 + retry * 1500
      console.warn('[robustDecomposer] 第' + (retry + 1) + '次完整重试', {
        delayMs,
        textLength: text.length,
        markerCount,
        previousError: lastError?.message ?? '无',
      })
      await sleep(delayMs)
    }

    for (const promptMode of promptModes) {
      for (let i = 0; i < uniqueModels.length; i++) {
        const { model, label } = uniqueModels[i]
        if (i > 0) await sleep(1500)

        try {
          const result = await tryDecomposeOnce(text, model, label, promptMode, retry)
          if (result.ok) {
            return {
              rawArray: result.rawArray,
              model: result.model,
              promptMode: result.promptMode,
            }
          }
          lastError = result.error ?? new Error('未知错误')

          // 空数组且仍有题号：同模型立即试 mandatory
          if (promptMode === 'primary' && markerCount >= 1) {
            const mandatory = await tryDecomposeOnce(text, model, label, 'mandatory', retry)
            if (mandatory.ok) {
              return {
                rawArray: mandatory.rawArray,
                model: mandatory.model,
                promptMode: 'mandatory',
              }
            }
            lastError = mandatory.error ?? lastError
          }
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err))
          console.error('[robustDecomposer] 模型调用/解析失败', {
            model,
            retry,
            promptMode,
            message: lastError.message,
            isDeepSeek: err instanceof DeepSeekApiError,
          })
        }
      }
    }

    console.warn('[robustDecomposer] 第' + (retry + 1) + '轮全部模型失败', {
      lastError: lastError?.message ?? '未知',
      remainingRetries: DECOMPOSE_MAX_RETRIES - retry - 1,
    })
  }

  // legacy batchPrompt 最后兜底
  if (hasQuestions) {
    console.warn('[robustDecomposer] 启用 legacy batchPrompt 兜底', { markerCount, textLength: text.length })
    const legacy = await decomposeWithLegacyPrompt(text, taskMeta)
    if (legacy.rawArray.length > 0) {
      return legacy
    }
  }

  if (isLikelyNonQuestionFragment(text)) {
    console.log('[robustDecomposer] 判定为 PDF 切分噪声片段，跳过', {
      textLength: text.length,
      preview: text.slice(0, 80),
    })
    return { rawArray: [], model: null, skippedFragment: true }
  }

  throw lastError || new Error('拆题失败：经 ' + DECOMPOSE_MAX_RETRIES + ' 轮重试，所有模型均未返回有效题目')
}

/** 针对缺失题号构造补拆 prompt：明确告知原题号，要求原样回填 */
function buildSupplementUserPrompt(chunkText, questionNumber) {
  return `【补拆任务 · 第 ${questionNumber} 题】
下方文本是试卷中遗漏的第 ${questionNumber} 题。请只提取这一道题，返回一个含 1 个对象的 JSON 数组。
【强制】该对象的 question_number 字段必须填写 ${questionNumber}，禁止从 1 重新编号。
该题若含 (1)(2)(3) 子问题，全部放在同一个 content 字段中，不要拆成多道题。
每道题必须包含：content(完整题干), answer(答案), analysis(解析), question_type, difficulty, knowledge_point；选择题含 options 数组。
${LATEX_STRICT_RULE}
${IMAGE_PLACEHOLDER_RULE}
只输出 JSON 数组，不要 markdown 代码块。

待补拆文本（第 ${questionNumber} 题）：
${chunkText}`
}

/** 按缺失题号补拆：每题独立一次 AI 调用，题号强制回填 */
async function supplementMissingQuestions(text, missingNumbers, taskMeta) {
  const chunks = buildSupplementChunks(text, missingNumbers)
  const supplements = []
  console.log('[coverage] 补拆开始', {
    missingNumbers,
    chunksFound: chunks.length,
    missingChunks: missingNumbers.filter(n => !chunks.some(c => c.number === n)),
  })
  for (const chunk of chunks) {
    const prompt = buildSupplementUserPrompt(chunk.text, chunk.number)
    try {
      const raw = await callDeepSeekAI(ROBUST_SYSTEM_PROMPT, prompt, {
        model: PRIMARY_MODEL,
        maxTokens: Math.min(MAX_TOKENS, 4096),
        timeoutMs: AI_TIMEOUT_MS,
        temperature: EXTRACT_TEMPERATURE,
        label: 'robust-coverage-supplement',
      })
      const { arraySlice } = cleanAiResponseString(raw)
      const arr = parseJsonArrayWithFallback(arraySlice || raw)
      for (const q of arr) {
        supplements.push({ ...q, question_number: chunk.number, source: '补拆' })
      }
      console.log('[coverage] 补拆单题成功', { number: chunk.number, got: arr.length })
    } catch (err) {
      console.warn('[coverage] 补拆单题失败', {
        number: chunk.number,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    await sleep(300)
  }
  return supplements
}

/**
 * 题号覆盖护栏包装层：所有调用方（forceDecomposeAndInsert / decomposeTextToQuestions）
 * 都必须经过此校验，未达 95% 自动补拆，最多 MAX_SUPPLEMENT_ROUNDS 轮。
 */
async function decomposeWithModels(text, taskMeta = {}) {
  const expectedNumbers = extractExpectedNumbers(text)
  const result = await _decomposeWithModelsRaw(text, taskMeta)

  let coverage = analyzeCoverage(expectedNumbers, result.rawArray)
  console.log('[coverage] 首轮校验', {
    expected: coverage.expectedCount,
    actual: coverage.actualCount,
    rate: coverage.rate,
    missing: coverage.missingNumbers,
    passed: coverage.passed,
  })

  if (coverage.passed || !expectedNumbers.length) {
    return { ...result, coverage }
  }

  let merged = [...result.rawArray]
  for (let round = 1; round <= COVERAGE_CONFIG.MAX_SUPPLEMENT_ROUNDS && !coverage.passed; round++) {
    const supplements = await supplementMissingQuestions(text, coverage.missingNumbers, taskMeta)
    if (!supplements.length) break
    merged = mergeByQuestionNumber(merged, supplements)
    coverage = analyzeCoverage(expectedNumbers, merged)
    console.log('[coverage] 补拆后校验', {
      round,
      expected: coverage.expectedCount,
      actual: coverage.actualCount,
      rate: coverage.rate,
      missing: coverage.missingNumbers,
      passed: coverage.passed,
    })
  }

  if (!coverage.passed) {
    console.warn('[coverage] 未达阈值，仍返回已拆题目（上层可据此拦截）', {
      rate: coverage.rate,
      threshold: coverage.threshold,
      missing: coverage.missingNumbers,
    })
  }

  return { ...result, rawArray: merged, coverage }
}

async function insertQuestionsToBank(batchId, teacherId, itemId, questions, taskMeta) {
  const admin = createServiceRoleClient()
  console.log('[robustDecomposer] Supabase 客户端已初始化（SERVICE_ROLE_KEY）', {
    batchId,
    teacherId,
    itemId,
    table: BANK,
  })

  const rows = questions.map((q, i) => normalizeBankInsertRow(q, batchId, teacherId, itemId, i, taskMeta))

  // ★ DSL 代码成图：AI 只输出 [[DSL:{...}]] 拓扑，Matplotlib 精确渲染成 <img>。
  //   渲染失败 → 回退该题原图裁切 <img> → 都没有则留白警告（绝不展示错误图）。
  for (const row of rows) {
    const fallback = String(row.content || '').match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] || ''
    for (const field of ['content', 'analysis']) {
      if (!/\[\[DSL:/.test(String(row[field] || ''))) continue
      try {
        const result = await replaceDslBlocks(row[field], { mode: 'html', style: 'textbook', fallbackImage: fallback })
        row[field] = result.text
        if (result.stats.rendered || result.stats.fallback || result.stats.warned) {
          console.log('[robustDecomposer] DSL 渲染', { field, stats: result.stats })
        }
      } catch (e) {
        console.warn('[robustDecomposer] DSL 渲染异常，清理残留标记', { field, error: e?.message })
        row[field] = String(row[field] || '').replace(/\[\[DSL:[\s\S]*?\]\]/g, '（图形渲染失败，请核对原图）')
      }
    }
  }

  // ★ 合规底线：三字段含 supabase / 非本站外链图片 / 半成品题，一律不允许入库。
  //   统一走合规守卫，命中即丢弃并打 COMPLIANCE_ALERT 日志报警。
  const darkCleaned = await stripDarkInlineImages(rows, { entry: 'robustDecomposer', batchId, itemId })
  const guarded = filterCompliantRows(darkCleaned, { entry: 'robustDecomposer', batchId, itemId })
  const cleanRows = guarded.rows
  const rejected = guarded.rejected

  console.log('[robustDecomposer] 准备入库', {
    batchId,
    itemId,
    rowCount: cleanRows.length,
    rejected,
    firstRowPreview: cleanRows[0] ? JSON.stringify(cleanRows[0]).slice(0, 400) : '(空)',
  })

  if (cleanRows.length === 0) {
    console.warn('[robustDecomposer] 全部题目均为半成品被拦截，跳过入库', { batchId, itemId })
    return 0
  }

  const { error, status, statusText } = await admin.from(BANK).insert(cleanRows)

  if (error) {
    console.error('[robustDecomposer] 入库失败', {
      batchId,
      itemId,
      httpStatus: status,
      statusText,
      message: error.message,
      code: error.code,
    })
    throw new Error(`batch_question_bank 入库失败: ${error.message}`)
  }

  console.log('[robustDecomposer] 入库成功', {
    batchId,
    itemId,
    insertedRows: rows.length,
    httpStatus: status,
  })

  return rows.length
}

/** 分块处理期间仅同步题目数，不修改任务 status（由 worker 收尾） */
async function syncImportedQuestionsOnly(batchId) {
  const realCount = await countBatchQuestionsInBank(batchId)
  const admin = getSupabaseAdmin()
  const { error } = await admin.from(TASKS).update({
    imported_questions: realCount,
    total_questions: realCount,
    updated_at: new Date().toISOString(),
  }).eq('batch_id', batchId)

  if (error) {
    console.error('[robustDecomposer] 同步 imported_questions 失败', { batchId, message: error.message })
    throw new Error(error.message)
  }

  console.log('[robustDecomposer] 已同步 imported_questions（未改 status）', {
    batchId,
    imported_questions: realCount,
  })

  return realCount
}

/**
 * 稳健拆题并入库（主入口）
 * @param {object} [options] itemId: 分块 ID；skipStatusSync: 默认 true
 */
export async function forceDecomposeAndInsert(batchId, teacherId, text, subject, grade, options = {}) {
  const normalizedBatchId = String(batchId ?? '').trim()
  const normalizedTeacherId = String(teacherId ?? '').trim()
  const chunkText = String(text ?? '').trim()
  const itemId = options.itemId ?? null
  const taskMeta = {
    subject: subject || '数学',
    grade: grade || '八年级',
    // 预提取的图片映射
    formulaImages: options.formulaImages || options.formula_images || [],
    images: options.images || options.extracted_images || [],
  }

  console.log('[robustDecomposer] === forceDecomposeAndInsert 开始 ===', {
    batchId: normalizedBatchId,
    teacherId: normalizedTeacherId,
    itemId,
    textLength: chunkText.length,
    subject: taskMeta.subject,
    grade: taskMeta.grade,
    primaryModel: PRIMARY_MODEL,
    backupModel: BACKUP_MODEL,
    likelyFragment: isLikelyNonQuestionFragment(chunkText),
  })

  if (!normalizedBatchId || !normalizedTeacherId) {
    return {
      success: false, insertedCount: 0, parsedCount: 0, questions: [],
      realCount: 0, status: 'failed', error: '缺少 batchId 或 teacherId',
    }
  }

  if (!chunkText) {
    return {
      success: false, insertedCount: 0, parsedCount: 0, questions: [],
      realCount: 0, status: 'failed', error: '文本为空，无法拆题', skipped: true,
    }
  }

  try {
    const decomposeResult = await decomposeWithModels(chunkText, taskMeta)

    if (decomposeResult.skippedFragment) {
      const realCount = await syncImportedQuestionsOnly(normalizedBatchId).catch(() => 0)
      return {
        success: true,
        skipped: true,
        skippedFragment: true,
        insertedCount: 0,
        parsedCount: 0,
        questions: [],
        realCount,
        status: 'running',
        model: null,
      }
    }

    const { rawArray, model, coverage } = decomposeResult
    if (coverage && !coverage.passed) {
      console.error('[coverage] 题号对齐率未达阈值，拒绝入库', {
        batchId: normalizedBatchId,
        itemId,
        rate: coverage.rate,
        threshold: coverage.threshold,
        missing: coverage.missingNumbers,
      })
      return {
        success: false,
        insertedCount: 0,
        parsedCount: coverage.actualCount,
        questions: [],
        realCount: 0,
        status: 'failed',
        error: `题号对齐率 ${(coverage.rate * 100).toFixed(1)}% 未达 ${(coverage.threshold * 100).toFixed(0)}%，缺失题号: ${coverage.missingNumbers.join(',')}`,
        coverage,
      }
    }
    const startSort = await countBatchQuestionsInBank(normalizedBatchId)
    const { valid: normalizedRaw, rawCount, filteredCount } = normalizeQuestionsBatch(
      rawArray,
      taskMeta,
      startSort,
    )

    let finalQuestions = filterCompleteQuestions(normalizedRaw)

    // 二次护栏：标准化后覆盖率若跌破阈值，补拆缺失题号并直接合并
    const expectedNumbers = extractExpectedNumbers(chunkText)
    let finalCoverage = analyzeCoverage(expectedNumbers, finalQuestions)
    if (!finalCoverage.passed && expectedNumbers.length) {
      console.warn('[coverage] 入库前标准化导致覆盖率下降，二次补拆', {
        rate: finalCoverage.rate,
        missing: finalCoverage.missingNumbers,
      })
      const supplements = await supplementMissingQuestions(chunkText, finalCoverage.missingNumbers, taskMeta)
      if (supplements.length) {
        const { valid: normalizedSupplements } = normalizeQuestionsBatch(supplements, { ...taskMeta, startSort: 0 }, 0)
        const rows = normalizedSupplements.length ? normalizedSupplements : supplements
        finalQuestions = mergeByQuestionNumber(finalQuestions, rows)
        finalCoverage = analyzeCoverage(expectedNumbers, finalQuestions)
      }
    }
    if (!finalCoverage.passed && expectedNumbers.length) {
      console.error('[coverage] 二次补拆后仍未达标，拒绝入库', { rate: finalCoverage.rate, missing: finalCoverage.missingNumbers })
      return {
        success: false, insertedCount: 0, parsedCount: finalQuestions.length, questions: [],
        realCount: 0, status: 'failed',
        error: `题号对齐率 ${(finalCoverage.rate * 100).toFixed(1)}% 未达阈值`, coverage: finalCoverage,
      }
    }

    console.log('[robustDecomposer] 标准化结果', {
      batchId: normalizedBatchId,
      itemId,
      rawCount,
      afterNormalize: normalizedRaw.length,
      afterCompleteness: finalQuestions.length,
      filteredCount,
      rejectedIncomplete: normalizedRaw.length - finalQuestions.length,
    })

    if (!finalQuestions.length) {
      const realCount = await syncImportedQuestionsOnly(normalizedBatchId).catch(() => 0)
      return {
        success: false,
        insertedCount: 0,
        parsedCount: rawCount,
        questions: [],
        realCount,
        status: 'running',
        error: '解析成功但无有效题目（标准化后为空）',
        model,
      }
    }

    const insertedCount = await insertQuestionsToBank(
      normalizedBatchId,
      normalizedTeacherId,
      itemId,
      finalQuestions,
      taskMeta,
    )

    const realCount = await syncImportedQuestionsOnly(normalizedBatchId)

    console.log('[robustDecomposer] === forceDecomposeAndInsert 完成 ===', {
      batchId: normalizedBatchId,
      itemId,
      insertedCount,
      parsedCount: finalQuestions.length,
      realCount,
      model,
      coverage: finalCoverage,
    })

    return {
      success: insertedCount > 0,
      insertedCount,
      parsedCount: finalQuestions.length,
      questions: finalQuestions,
      coverage: finalCoverage,
      realCount,
      status: 'running',
      model,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[robustDecomposer] === forceDecomposeAndInsert 失败 ===', {
      batchId: normalizedBatchId,
      itemId,
      message: msg,
      stack: err instanceof Error ? err.stack : undefined,
    })

    const realCount = await syncImportedQuestionsOnly(normalizedBatchId).catch(() => 0)

    const rawPreview = err?.rawPreview ?? err?.cause?.rawPreview
    return {
      success: false,
      insertedCount: 0,
      parsedCount: 0,
      questions: [],
      realCount,
      status: 'running',
      error: msg,
      rawPreview,
      jsonParseFailed: /JSON\s*解析|JSON\s*修复|repairJSON/i.test(msg),
    }
  }
}

/**
 * 稳健拆题（不入库）：DeepSeek 拆题 → 标准化 → 公式/图片占位符替换
 * 供上传拆题、预览等场景复用，与批量拆题同一套 prompt 与 normalizer。
 *
 * @param {string} text 试卷文本（含【公式】、[图片占位符] 等）
 * @param {object} [meta] subject, grade, formulaImages, images, startSort, _formulaIdx, _imageIdx
 * @returns {Promise<object[]>}
 */
export async function decomposeTextToQuestions(text, meta = {}) {
  const chunkText = String(text ?? '').trim()
  if (!chunkText) return []

  const taskMeta = {
    subject: meta.subject || '数学',
    grade: meta.grade || '八年级',
    formulaImages: meta.formulaImages || meta.formula_images || [],
    images: meta.images || meta.extracted_images || [],
    _formulaIdx: meta._formulaIdx ?? 0,
    _imageIdx: meta._imageIdx ?? 0,
  }

  const decomposeResult = await decomposeWithModels(chunkText, taskMeta)

  if (decomposeResult.skippedFragment) {
    console.log('[robustDecomposer] decomposeTextToQuestions 跳过噪声片段', {
      textLength: chunkText.length,
    })
    return []
  }

  const { rawArray, coverage } = decomposeResult
  const expectedNumbers = extractExpectedNumbers(chunkText)
  const startSort = Number.isFinite(Number(meta.startSort)) ? Number(meta.startSort) : 0
  let { valid: normalizedRaw } = normalizeQuestionsBatch(rawArray, taskMeta, startSort)
  let normalizedQuestions = filterCompleteQuestions(normalizedRaw)

  // 二次护栏：标准化后若跌破阈值，对新增缺失题号补拆并直接合并（不再过会误杀的过滤器）
  let finalCoverage = analyzeCoverage(expectedNumbers, normalizedQuestions)
  if (!finalCoverage.passed && expectedNumbers.length) {
    console.warn('[coverage] 标准化后覆盖率下降，触发二次补拆', {
      before: coverage?.rate,
      after: finalCoverage.rate,
      missing: finalCoverage.missingNumbers,
    })
    const supplements = await supplementMissingQuestions(chunkText, finalCoverage.missingNumbers, taskMeta)
    if (supplements.length) {
      // 对补拆题做轻量标准化（只补字段，不做完整性过滤）
      const { valid: normalizedSupplements } = normalizeQuestionsBatch(supplements, { ...taskMeta, startSort: 0 }, 0)
      const supplementRows = normalizedSupplements.length ? normalizedSupplements : supplements
      normalizedQuestions = mergeByQuestionNumber(normalizedQuestions, supplementRows)
      finalCoverage = analyzeCoverage(expectedNumbers, normalizedQuestions)
      console.log('[coverage] 二次补拆后', { rate: finalCoverage.rate, missing: finalCoverage.missingNumbers, passed: finalCoverage.passed })
    }
  }
  meta._formulaIdx = taskMeta._formulaIdx
  meta._imageIdx = taskMeta._imageIdx

  console.log('[robustDecomposer] decomposeTextToQuestions 完成', {
    rawCount: rawArray.length,
    validCount: normalizedQuestions.length,
    coverage: finalCoverage,
    formulaIdx: taskMeta._formulaIdx,
    imageIdx: taskMeta._imageIdx,
  })

  const result = normalizedQuestions.map((q) => ({
    ...q,
    source: q.source || '试卷导入',
  }))
  // 覆盖率作为数组属性透传，不改变 Array 语义（基准测试与上层可读取）
  result.coverage = finalCoverage
  return result
}
