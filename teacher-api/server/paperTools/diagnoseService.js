/**
 * server/paperTools/diagnoseService.js —— 逐题诊断 v3（NA 规则 + 长文本防截断 + 规则细化）
 *
 * 输入：stem, standardAnswer, studentProcess（与 imageBase64 二选一）, steps?, fullScore?, maxTokens?
 * 输出：
 *  { correct: true|false|'NA', score, fullScore, firstFailStep,
 *    dimensions:{knowledge,ability,process}, mainCause, secondaryCause,
 *    evidence, confidence, undetermined, answer_unreadable }
 *
 * NA 规则（禁止判错）：
 *  - 学生最终答案为空 / 不可读 / 无作答证据 → correct='NA', mainCause='NA',
 *    secondaryCause='NA', undetermined=true, answer_unreadable=true，不调用 AI 猜判。
 *
 * 长文本防截断：
 *  - 依据输入长度动态提高 maxTokens（默认 1600+总字数/1.5，夹在 2048~8192）；
 *  - JSON 解析失败时用 8192 maxTokens 重试一次；
 *  - 仍失败 → 显式抛错（diagnose_json_truncated），绝不静默返回。
 *
 * 枚举 v2：K1 概念/K2 公式/K3 定理条件；A1 运算/A2 推理/A3 空间/A4 数据/A5 建模；
 *          P1 审题/P2 策略/P3 表达/P4 检验。
 */
import { callDoubaoAI, callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'

export const DIAG_ENUM_V2 = Object.freeze({
  knowledge: { K1: '概念', K2: '公式', K3: '定理条件' },
  ability: { A1: '运算', A2: '推理', A3: '空间', A4: '数据', A5: '建模' },
  process: { P1: '审题', P2: '策略', P3: '表达', P4: '检验' },
})

const OCR_SYSTEM = '你是严谨的数学试卷手写识别器。只输出识别到的学生手写过程文本，不要解释；忽略印刷内容。'
const OCR_PROMPT = '识别这张学生答题区图片中的手写解题过程（保留公式，可转写为 LaTeX）。看不清的用 [?] 标记，不要编造。'

const DIAG_SYSTEM = '你是严谨的高中数学阅卷老师。只输出 JSON，不要解释。'
const DIAG_PROMPT = (stem, answer, steps, process, fullScore) => `请对下面这道题的【学生解答过程】做判定（v2/v3），只输出 JSON：
{
 "correct": true/false,
 "score": 0到${fullScore}的数字,
 "firstFailStep": 第一个出错的踩分点序号（1 起；无错误/未判定用 -1）,
 "dimensions": {"knowledge": "K1|K2|K3|null", "ability": "A1|A2|A3|A4|A5|null", "process": "P1|P2|P3|P4|null"},
 "mainCause": "主因代码（K1-K3 / A1-A5 / P1-P4）",
 "secondaryCause": "次因代码或 null",
 "evidence": ["证据1（引用学生过程片段/缺失点）", "证据2..."],
 "confidence": 0~1,
 "undetermined": true/false
}

枚举定义：
- knowledge: K1 概念、K2 公式、K3 定理条件
- ability: A1 运算、A2 推理、A3 空间、A4 数据、A5 建模
- process: P1 审题、P2 策略、P3 表达、P4 检验

分类规则（必须遵守）：
1) 抄写/化简中遗漏项（如分母漏写、符号丢项、移项漏项）→ **A1 运算**；只有纯格式/书写不规范（不影响实质）才归 **P3 表达**；
2) 对定义理解错误（如定义域/向量夹角/函数奇偶性定义理解错）→ **K1 概念**；
3) 定理适用条件遗漏（如基本不等式未验正数/等号、导数未验条件、几何定理条件缺失）→ **K3 定理条件**；
4) 学生最终答案为空/完全不可读 → 不应出现（服务端会先走 NA 规则），若你判断证据不足输出 undetermined=true。

规则：
- 学生过程与标准答案实质一致（方法不同但正确也算）→ correct=true、score=${fullScore}、firstFailStep=-1、mainCause=null、undetermined=false；
- 错误 → 指出第一个错的踩分点序号与主因/次因；score 按踩分点给分；
- evidence 至少给出 1 条可核对依据；
- 只输出 JSON 对象。

【题干】
${stem}

【标准答案】
${answer}

【标准解踩分点】
${steps && steps.length ? JSON.stringify(steps) : '（未提供）'}

【学生过程】
${process}
`

const DIM_CODES = {
  knowledge: new Set(['K1', 'K2', 'K3']),
  ability: new Set(['A1', 'A2', 'A3', 'A4', 'A5']),
  process: new Set(['P1', 'P2', 'P3', 'P4']),
}
const CAUSE_CODES = new Set([...DIM_CODES.knowledge, ...DIM_CODES.ability, ...DIM_CODES.process])

function normDim(dims, key) {
  const v = dims && typeof dims === 'object' ? dims[key] : null
  const s = v == null ? '' : String(v).trim()
  return DIM_CODES[key].has(s) ? s : null
}

function normCause(code) {
  const s = code == null ? '' : String(code).trim()
  return CAUSE_CODES.has(s) ? s : null
}

function clampScore(score, fullScore) {
  const n = Number(score)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(fullScore, Math.round(n * 10) / 10))
}

/** 依据输入长度计算 maxTokens（防长文本 JSON 截断） */
export function computeMaxTokens(textLength, override) {
  const n = Number(override)
  if (Number.isFinite(n) && n > 0) return Math.max(512, Math.min(8192, Math.round(n)))
  const base = 1600 + Math.ceil(Math.max(0, textLength) / 1.5)
  return Math.max(2048, Math.min(8192, base))
}

/** 从 AI 原始输出中解析 JSON；失败显式抛错（含截断提示） */
export function parseDiagnoseResponse(raw, maxTokens = 0) {
  const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const i = s.indexOf('{'), j = s.lastIndexOf('}')
  if (i < 0 || j <= i) {
    throw new Error(`diagnose_json_invalid: AI 输出不是 JSON（maxTokens=${maxTokens}，outputLen=${s.length}）`)
  }
  try {
    return JSON.parse(s.slice(i, j + 1))
  } catch (e) {
    const looksTruncated = !s.trim().endsWith('}') || /Unexpected end|Unterminated|Unterminated string/i.test(String(e?.message || ''))
    throw new Error(`diagnose_json_${looksTruncated ? 'truncated' : 'parse_failed'}: ${String(e?.message || e).slice(0, 160)}（maxTokens=${maxTokens}，outputLen=${s.length}）`)
  }
}

export async function ocrStudentProcess({ imageBase64, mimeType = 'image/png', bbox = null } = {}) {
  if (!imageBase64) return { text: '', used: false }
  let base64 = String(imageBase64).replace(/^data:[^,]+,/, '')
  if (bbox && typeof bbox === 'object') {
    try {
      const sharpMod = await import('sharp')
      const sharp = sharpMod.default || sharpMod
      const buf = Buffer.from(base64, 'base64')
      const meta = await sharp(buf).metadata()
      const left = Math.max(0, Math.round(Number(bbox.left ?? bbox.x ?? 0)))
      const top = Math.max(0, Math.round(Number(bbox.top ?? bbox.y ?? 0)))
      const width = Math.min(meta.width - left, Math.round(Number(bbox.width ?? meta.width)))
      const height = Math.min(meta.height - top, Math.round(Number(bbox.height ?? meta.height)))
      if (width > 10 && height > 10) {
        const out = await sharp(buf).extract({ left, top, width, height }).png().toBuffer()
        base64 = out.toString('base64')
        mimeType = 'image/png'
      }
    } catch (e) {
      console.warn('[diagnose] 切答题区失败，使用整图:', e?.message || e)
    }
  }
  const text = await callDoubaoVisionAI(OCR_SYSTEM, OCR_PROMPT, base64, mimeType, { maxTokens: 2048, temperature: 0.01 })
  return { text: String(text || '').trim(), used: true }
}

/** NA 结果：空/不可读最终答案，禁止判错 */
export function naResult(fullScore, reason) {
  return {
    correct: 'NA',
    score: 0,
    fullScore,
    firstFailStep: -1,
    dimensions: { knowledge: null, ability: null, process: null },
    mainCause: 'NA',
    secondaryCause: 'NA',
    evidence: [reason],
    confidence: 0.1,
    undetermined: true,
    answer_unreadable: true,
    enumVersion: 'v2',
  }
}

/** 判定学生过程是否“不可读/空” */
export function isUnreadable(processText) {
  const t = String(processText || '').trim()
  if (!t) return true
  const stripped = t.replace(/\[[?？]+\]|[?？]+/g, '').replace(/\s+/g, '')
  return stripped.length < 1
}

export async function diagnoseQuestion(input = {}) {
  const stem = String(input.stem || '').trim()
  const answer = String(input.standardAnswer || input.answer || '').trim()
  if (!stem) throw new Error('缺少题干 stem')
  if (!answer) throw new Error('缺少标准答案 standardAnswer')
  const steps = Array.isArray(input.steps) ? input.steps : []
  const stepSum = steps.reduce((s, x) => s + (Number(x?.score) || 0), 0)
  const fullScore = Number.isFinite(Number(input.fullScore)) && Number(input.fullScore) > 0
    ? Number(input.fullScore) : (stepSum > 0 ? stepSum : 10)

  let processText = String(input.studentProcess || '').trim()
  let ocrUsed = false
  if (!processText && input.imageBase64) {
    const ocr = await ocrStudentProcess({
      imageBase64: input.imageBase64, mimeType: input.mimeType || 'image/png', bbox: input.bbox || null,
    })
    processText = ocr.text
    ocrUsed = ocr.used
  }
  // NA 规则：空/不可读 → 禁止判错
  if (isUnreadable(processText)) {
    return { ...naResult(fullScore, '学生最终答案为空或不可读（NA）'), student_process_text: processText, ocr_used: ocrUsed }
  }
  if (!isDoubaoConfigured()) throw new Error('AI 服务未配置（DOUBAO_*）')

  const inputLen = stem.length + answer.length + processText.length + JSON.stringify(steps).length
  let maxTokens = computeMaxTokens(inputLen, input.maxTokens)
  const prompt = DIAG_PROMPT(stem, answer, steps, processText, fullScore)
  let data = null
  let firstError = null
  for (let attempt = 0; attempt < 2 && !data; attempt++) {
    const tokens = attempt === 0 ? maxTokens : Math.min(8192, Math.max(maxTokens, 8192))
    const raw = await callDoubaoAI(DIAG_SYSTEM, prompt, { maxTokens: tokens, temperature: 0.01 })
    try {
      data = parseDiagnoseResponse(raw, tokens)
    } catch (e) {
      firstError = e
      if (attempt === 0) maxTokens = tokens
    }
  }
  if (!data) {
    // 显式报错，不静默
    throw new Error(String(firstError?.message || 'diagnose_json_invalid').slice(0, 500))
  }

  const undetermined = data.undetermined === true || data.correct === 'NA' || data.correct === null
  const evidence = Array.isArray(data.evidence)
    ? data.evidence.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
    : []
  if (undetermined) {
    return {
      ...naResult(fullScore, evidence[0] || '判定证据不足（NA）'),
      evidence: evidence.length ? evidence : ['判定证据不足（NA）'],
      student_process_text: processText, ocr_used: ocrUsed,
    }
  }
  if (!evidence.length) {
    return { ...naResult(fullScore, '判定缺少可核对证据（NA）'), student_process_text: processText, ocr_used: ocrUsed }
  }
  const aiConf = Math.max(0, Math.min(1, Number(data.confidence) || 0))
  const evidenceFactor = Math.min(0.9, 0.3 + 0.15 * evidence.length)
  const confidence = Math.max(0.1, Math.min(0.99, Math.round((evidenceFactor * 0.6 + aiConf * 0.4) * 100) / 100))
  const correct = data.correct === true || data.correct === 'true'
  const firstFailStepRaw = Number(data.firstFailStep)
  return {
    correct,
    score: correct ? fullScore : clampScore(data.score, fullScore),
    fullScore,
    firstFailStep: correct ? -1 : (Number.isFinite(firstFailStepRaw) && firstFailStepRaw >= 1 ? Math.round(firstFailStepRaw) : -1),
    dimensions: {
      knowledge: normDim(data.dimensions, 'knowledge'),
      ability: normDim(data.dimensions, 'ability'),
      process: normDim(data.dimensions, 'process'),
    },
    mainCause: correct ? null : normCause(data.mainCause),
    secondaryCause: correct ? null : normCause(data.secondaryCause),
    evidence,
    confidence,
    undetermined: false,
    answer_unreadable: false,
    student_process_text: processText.slice(0, 8000),
    ocr_used: ocrUsed,
    enumVersion: 'v2',
  }
}
