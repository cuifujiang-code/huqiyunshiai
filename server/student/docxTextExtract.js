/**
 * 从 DOCX 缓冲提取纯文本（用于读取试卷库里的答案文件）
 */
import mammoth from 'mammoth'

/**
 * @param {Buffer} buffer
 * @returns {Promise<string>}
 */
export async function extractTextFromDocxBuffer(buffer) {
  if (!buffer?.length) return ''
  try {
    const result = await mammoth.extractRawText({ buffer })
    return (result?.value || '').trim()
  } catch (err) {
    console.warn('[docxTextExtract] 提取失败:', err?.message)
    return ''
  }
}
