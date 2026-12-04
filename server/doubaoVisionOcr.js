/**
 * 豆包视觉 OCR — 拍照搜题、答题卡诊断等通用场景
 */
import { callDoubaoVisionAI, isDoubaoConfigured } from './doubaoClient.js'

export class DoubaoVisionOcrError extends Error {
  constructor(message, detail = {}) {
    super(message)
    this.name = 'DoubaoVisionOcrError'
    this.detail = detail
  }

  toJSON() {
    return { name: this.name, message: this.message, detail: this.detail }
  }
}

export { isDoubaoConfigured as isDoubaoVisionOcrConfigured }

const PHOTO_SEARCH_VISION_SYSTEM = `你是 K12 拍照搜题 OCR 专家。请仔细查看题目图片，提取完整题干文字。

要求：
- 保留题号、选项、公式（LaTeX：行内 $...$，独立 $$...$$）
- 图表用文字简要描述
- 只输出识别正文，不要解释或 JSON`

const ANSWER_SHEET_VISION_SYSTEM = `你是 K12 学生答题卡/试卷手写 OCR 专家。请识别图片中的手写答案与批注。

要求：
- 按题号顺序输出，保留「第N题」等结构
- 公式用 LaTeX（$...$ / $$...$$）
- 看不清处标注 (?)
- 只输出识别正文，不要 JSON`

function requireDoubaoVision() {
  if (!isDoubaoConfigured()) {
    throw new DoubaoVisionOcrError(
      '豆包视觉 OCR 未配置：请在环境变量中设置 DOUBAO_API_KEY 与 DOUBAO_VISION_MODEL（ep- 推理接入点）',
    )
  }
}

/** 拍照搜题：单张题目图片 → 文字 */
export async function recognizePhotoQuestionDoubao(
  base64,
  { fileName = 'photo.jpg', mimeType = 'image/jpeg' } = {},
) {
  requireDoubaoVision()
  if (!base64?.trim()) {
    throw new DoubaoVisionOcrError(`图片 ${fileName} 数据为空`)
  }

  try {
    const text = await callDoubaoVisionAI(
      PHOTO_SEARCH_VISION_SYSTEM,
      `请识别这张题目图片（${fileName}）的完整文字内容，输出原文。`,
      base64,
      mimeType,
      { label: 'Doubao-PhotoSearch-OCR', timeoutMs: 90000 },
    )
    console.log('[DoubaoVisionOCR] 拍照搜题识别完成', { fileName, textLength: text.length })
    return text.trim()
  } catch (err) {
    throw new DoubaoVisionOcrError(err instanceof Error ? err.message : '豆包视觉 OCR 失败', {
      fileName,
    })
  }
}

/** 单张答题卡 Base64 → 手写文字（与阿里云 OCR 接口对齐） */
export async function recognizeHandwritingBase64Doubao(base64, { fileName = 'image', mimeType = 'image/jpeg' } = {}) {
  requireDoubaoVision()
  if (!base64?.trim()) {
    throw new DoubaoVisionOcrError(`图片 ${fileName} 数据为空`)
  }

  try {
    const text = await callDoubaoVisionAI(
      ANSWER_SHEET_VISION_SYSTEM,
      `请识别这张答题卡/手写答卷图片（${fileName}）的全部手写内容。`,
      base64,
      mimeType,
      // maxTokens 收敛到 2000：单页手写内容远用不到 4096，
      // 一次分析要跑 N 页，固定高上限会白烧配额。
      { label: 'Doubao-Diagnosis-OCR', timeoutMs: 120000, maxTokens: 2000 },
    )
    console.log('[DoubaoVisionOCR] 答题卡识别完成', { fileName, textLength: text.length })
    return text.trim()
  } catch (err) {
    throw new DoubaoVisionOcrError(err instanceof Error ? err.message : '豆包视觉 OCR 失败', {
      fileName,
    })
  }
}

/**
 * 图片转 Word 专用 OCR Prompt：
 * OCR 的 LaTeX 只是「中间格式」，后端会交给 pandoc 生成 Word 原生 OMML 公式，
 * 所以严禁在结果里输出裸 LaTeX 说明、代码块、HTML 或 JSON。
 */
const PAPER_TO_WORD_VISION_SYSTEM = `你是 K12 试卷 OCR 转 Word 专家。请识别图片中的印刷试题与手写答案，输出可直接交给 Word 排版系统处理的 Markdown。

严格要求：
- 只输出 Markdown 正文；数学公式用 $...$（行内）或 $$...$$（独立）标注，系统会自动转成 Word 里可双击编辑的原生公式。
- 不要解释 LaTeX 语法，不要输出代码块围栏（\`\`\`）、HTML 标签、JSON 或图片链接。
- 保留原卷题号、选项顺序与大题标题；大题标题用 "## 一、……" 形式。
- 手写笔迹请单独标注「手写答案：」并放在对应题目之后，不要混进题干。
- 图形/表格用「（图）」「（表）」占位并简短描述其含义，不要输出 base64 或网址。
- 看不清的字标注 (?)；只输出识别正文，不要任何前言后语。`

/** 多页试卷 → 适合 pandoc 转 OMML Word 的 Markdown（图片转 Word 专用） */
export async function recognizePaperForWordDoubao(images, onProgress) {
  requireDoubaoVision()
  const parts = []
  for (let i = 0; i < images.length; i++) {
    const img = images[i]
    onProgress?.(i + 1, images.length, img.name)
    const text = await callDoubaoVisionAI(
      PAPER_TO_WORD_VISION_SYSTEM,
      `请识别这张试卷图片（${img.name || `第${i + 1}页`}），按原卷顺序输出 Markdown 正文。`,
      img.base64,
      img.mimeType || 'image/jpeg',
      { label: 'Doubao-PaperToWord-OCR', timeoutMs: 120000, maxTokens: 6000 },
    )
    parts.push(String(text || '').trim())
  }
  return parts.filter(Boolean).join('\n\n')
}

const MIN_PAGE_CHARS = 10
const MIN_TOTAL_CHARS = 30

/** 多张答题卡识别并合并（与 alibabaHandwritingOcr 返回结构一致） */
export async function recognizeHandwritingImagesDoubao(images, onProgress) {
  requireDoubaoVision()
  const parts = []

  for (let i = 0; i < images.length; i++) {
    const img = images[i]
    onProgress?.(i + 1, images.length, img.name)

    const text = await recognizeHandwritingBase64Doubao(img.base64, {
      fileName: img.name,
      mimeType: img.mimeType || 'image/jpeg',
    })
    parts.push({
      index: i + 1,
      name: img.name,
      text: text.trim(),
    })
  }

  const combinedText = parts
    .map((p) => `--- 答题卡第 ${p.index} 张（${p.name}）---\n${p.text || '（未识别到文字）'}`)
    .join('\n\n')

  const incomplete =
    combinedText.length < MIN_TOTAL_CHARS ||
    parts.some((p) => p.text.length < MIN_PAGE_CHARS)

  // parts 是逐页原文 —— 上层可据此推断每页有哪些题号，
  // 从而省掉一次「版面扫描」视觉调用（每张图省一次）。
  return { combinedText, incomplete, pageCount: parts.length, parts }
}
