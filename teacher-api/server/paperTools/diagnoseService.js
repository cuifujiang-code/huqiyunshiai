/**
 * server/paperTools/diagnoseService.js —— 逐题诊断 v2（最急 95% 路径）
 *
 * 输入：
 *   stem              题干（必填）
 *   standardAnswer    标准答案（必填）
 *   studentProcess    学生过程文本（与 imageBase64 二选一）
 *   imageBase64       学生答题区图片（可带 bbox 切块）
 *   steps             标准解踩分点（可选）[{step:1, point:"...", score:3}]
 *   fullScore         本题满分（可选；默认 steps 合计，无 steps 时 10）
 *
 * 输出（v2）：
 *   { correct, score, fullScore, firstFailStep,
 *     dimensions:{knowledge, ability, process},   // 枚举代码或 null
 *     mainCause, secondaryCause, evidence, confidence, undetermined,
 *     student_process_text, ocr_used }
 *
 * 枚举（v2）：
 *   knowledge: K1 概念 | K2 公式 | K3 定理条件
 *   ability:   A1 运算 | A2 推理 | A3 空间 | A4 数据 | A5 建模
 *   process:   P1 审题 | P2 策略 | P3 表达 | P4 检验
 *
 * 铁律：无学生作答证据 → undetermined=true，不调用 AI 猜判。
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
const DIAG_PROMPT = (stem, answer, steps, process, fullScore) => `请对下面这道题的【学生解答过程】做判定（v2），只输出 JSON：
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

规则：
- 学生过程与标准答案实质一致（方法不同但正确也算）→ correct=true、score=${fullScore}、firstFailStep=-1、mainCause=null、undetermined=false；
- 错误 → 指出第一个错的踩分点序号与主因/次因；score 按踩分点给分；
- 学生过程不足以判断（空/看不懂/无作答证据）→ undetermined=true，不许猜；
- evidence 至少给出 1 条可核对依据（引用过程片段或指出缺失）；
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

/**
 * 手写过程 OCR（可选 bbox 切块：{left,top,width,height} 像素，基于原图）。
 */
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

function undeterminedResult(fullScore, reason) {
  return {
    correct: false,
    score: 0,
    fullScore,
    firstFailStep: -1,
    dimensions: { knowledge: null, ability: null, process: null },
    mainCause: null,
    secondaryCause: null,
    evidence: [reason],
    confidence: 0.1,
    undetermined: true,
    enumVersion: 'v2',
  }
}

/**
 * 逐题诊断 v2。
 */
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
  // 无学生作答证据：直接 undetermined，不猜
  if (!processText || /^\s*\[?[?？]+\]?\s*$/.test(processText)) {
    return { ...undeterminedResult(fullScore, '未提供可识别的学生作答证据（过程为空或不可识别）'), student_process_text: processText, ocr_used: ocrUsed }
  }
  if (!isDoubaoConfigured()) throw new Error('AI 服务未配置（DOUBAO_*）')

  const raw = await callDoubaoAI(DIAG_SYSTEM, DIAG_PROMPT(stem, answer, steps, processText, fullScore),
    { maxTokens: 1200, temperature: 0.01 })
  let data
  try {
    const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const i = s.indexOf('{'), j = s.lastIndexOf('}')
    data = JSON.parse(i >= 0 && j > i ? s.slice(i, j + 1) : s)
  } catch {
    throw new Error('AI 判定返回无法解析为 JSON')
  }
  const undetermined = data.undetermined === true
  const evidence = Array.isArray(data.evidence)
    ? data.evidence.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
    : []
  if (undetermined) {
    return {
      ...undeterminedResult(fullScore, evidence[0] || 'AI 判定证据不足'),
      evidence: evidence.length ? evidence : ['AI 判定证据不足'],
      student_process_text: processText, ocr_used: ocrUsed,
    }
  }
  if (!evidence.length) {
    return { ...undeterminedResult(fullScore, '判定缺少可核对证据，按规则转 undetermined'), student_process_text: processText, ocr_used: ocrUsed }
  }
  const aiConf = Math.max(0, Math.min(1, Number(data.confidence) || 0))
  const evidenceFactor = Math.min(0.9, 0.3 + 0.15 * evidence.length)
  const confidence = Math.max(0.1, Math.min(0.99, Math.round((evidenceFactor * 0.6 + aiConf * 0.4) * 100) / 100))
  const correct = !!data.correct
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
    student_process_text: processText.slice(0, 8000),
    ocr_used: ocrUsed,
    enumVersion: 'v2',
  }
}
