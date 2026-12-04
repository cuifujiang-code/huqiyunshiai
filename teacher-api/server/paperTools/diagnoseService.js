/**
 * server/paperTools/diagnoseService.js —— 逐题诊断（题干 + 标准答案 + 学生过程）
 *
 * 功能：
 *  1) 手写过程 OCR：学生答题区图片（可带 bbox 切块）→ VLM 识别手写过程；
 *  2) 判定：correct / error_cause / basis（依据） / confidence（0~1）。
 *
 * 输出结构（供前端/题库使用）：
 *  { correct: boolean, error_cause: string, basis: string, confidence: number,
 *    student_process_text: string, ocr_used: boolean }
 */
import { callDoubaoAI, callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'

const OCR_SYSTEM = '你是严谨的数学试卷手写识别器。只输出识别到的学生手写过程文本，不要解释；忽略印刷内容。'
const OCR_PROMPT = '识别这张学生答题区图片中的手写解题过程（保留公式，可转写为 LaTeX）。看不清的用 [?] 标记，不要编造。'

const DIAG_SYSTEM = '你是严谨的高中数学阅卷老师。只输出 JSON，不要解释。'
const DIAG_PROMPT = (stem, answer, process) => `请对下面这道题的【学生解答过程】做判定，返回 JSON：
{"correct": true/false, "error_cause": "错误原因（正确则为空字符串）", "basis": "判定依据（对应标准答案的关键步骤/知识点）", "confidence": 0~1}

【题干】
${stem}

【标准答案】
${answer}

【学生过程】
${process}

要求：
- 学生过程若与标准答案实质一致（方法不同但正确也可）判 correct=true；
- 错误要指出具体错因（概念/计算/逻辑/漏条件/未完成）；
- confidence 表示你对该判定的置信度；
- 只输出 JSON 对象。`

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

/**
 * 逐题诊断。
 * @param {{stem:string, standardAnswer:string, studentProcess?:string, imageBase64?:string, mimeType?:string, bbox?:object}} input
 */
export async function diagnoseQuestion(input = {}) {
  const stem = String(input.stem || '').trim()
  const answer = String(input.standardAnswer || input.answer || '').trim()
  if (!stem) throw new Error('缺少题干 stem')
  if (!answer) throw new Error('缺少标准答案 standardAnswer')
  if (!isDoubaoConfigured()) throw new Error('AI 服务未配置（DOUBAO_*）')

  let processText = String(input.studentProcess || '').trim()
  let ocrUsed = false
  if (!processText && input.imageBase64) {
    const ocr = await ocrStudentProcess({
      imageBase64: input.imageBase64, mimeType: input.mimeType || 'image/png', bbox: input.bbox || null,
    })
    processText = ocr.text
    ocrUsed = ocr.used
  }
  if (!processText) throw new Error('缺少学生过程（文本或图片）')

  const raw = await callDoubaoAI(DIAG_SYSTEM, DIAG_PROMPT(stem, answer, processText), { maxTokens: 1024, temperature: 0.01 })
  let data
  try {
    const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const i = s.indexOf('{'), j = s.lastIndexOf('}')
    data = JSON.parse(i >= 0 && j > i ? s.slice(i, j + 1) : s)
  } catch {
    throw new Error('AI 判定返回无法解析为 JSON')
  }
  return {
    correct: !!data.correct,
    error_cause: String(data.error_cause || ''),
    basis: String(data.basis || ''),
    confidence: Math.max(0, Math.min(1, Number(data.confidence) || 0)),
    student_process_text: processText.slice(0, 8000),
    ocr_used: ocrUsed,
  }
}
