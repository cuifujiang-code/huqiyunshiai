/**
 * 扫描版 PDF 视觉 OCR 降级（决策 3 · 多级降级）
 * pdfToImages 转 PNG → 豆包视觉 OCR 逐页提取文本 → 交回正常拆题链路
 */
import { pdfBufferToImages } from '../student/pdfToImages.js'
import { callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'

const OCR_SYSTEM = `你是试卷 OCR 引擎。把图片中的数学试卷内容逐字转录为纯文本。
要求：
- 保留题号（1. 2. 3. …）、选项（A. B. C. D.）、子问题编号（1)(2)(3)
- 数学公式转为 LaTeX（行内用 $...$）
- 不要总结、不要解释、不要输出 Markdown，只输出转录文本`

/** 扫描版 PDF → 豆包视觉 OCR 文本 */
export async function pdfToTextViaVision(buffer, meta = {}) {
  if (!isDoubaoConfigured()) {
    throw new Error('豆包视觉未配置，无法对扫描版 PDF 做 OCR 降级')
  }
  const images = await pdfBufferToImages(buffer, { maxPages: meta.maxPages || 20, scale: 1.5 })
  if (!images?.length) throw new Error('PDF 转图失败（无页面输出）')

  const pages = []
  for (let i = 0; i < images.length; i++) {
    const img = images[i]
    const base64 = typeof img === 'string' ? img : (img.base64 || img.data || img.buffer?.toString('base64'))
    if (!base64) continue
    try {
      const text = await callDoubaoVisionAI(
        OCR_SYSTEM,
        `这是试卷第 ${i + 1}/${images.length} 页，请完整转录本页所有题目内容。`,
        base64,
        'image/png',
        { label: `pdf-vision-ocr-p${i + 1}`, maxTokens: 4096 },
      )
      pages.push(String(text || '').trim())
      console.log('[pdfVisionFallback] 页 OCR 完成', { page: i + 1, chars: pages[pages.length - 1].length })
    } catch (err) {
      console.warn('[pdfVisionFallback] 页 OCR 失败', {
        page: i + 1, message: err instanceof Error ? err.message : String(err),
      })
    }
  }
  const text = pages.filter(Boolean).join('\n\n')
  if (!text || text.length < 100) throw new Error('视觉 OCR 未提取到足够文本')
  return { text, type: 'pdf-vision-ocr', pageCount: images.length }
}
