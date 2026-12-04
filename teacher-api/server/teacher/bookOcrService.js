/**
 * 手写 PDF/图片 → 辅导书章节（五步智能转化管道）
 *
 * 管道流程：
 * 1. 视觉OCR提取 — 豆包视觉识别 + [手写]/[印刷] 区分 + LaTeX 公式化
 * 2. 语义分析分类 — 轻量 AI 分类每个 block 的 type/source/role/flags
 * 3. 智能匹配重组 — 手写思路匹配到对应题目 + 教学顺序重排
 * 4. 排版视觉分层 — LaTeX 纠错 + 格式校准（感知手写类型）
 * 5. 可选增强 — SmartGenerator 题库增补 + 双版本生成
 */
import { saveBook } from './bookStore.js'
import { ocrJsonToBookContent, countBookBlocks } from './bookImport.js'
import { processBookOcrImages } from './bookDoubaoOcr.js'
import { formatBookLayoutWithAi } from './bookFormatAi.js'
import { cleanBookChapters, cleanOverEscapedLatex } from './bookDocxClean.js'
import { intelligentRestructureWithAi, countHandwritingBlocks } from './bookIntelligentRestructure.js'
import { semanticAnalyzeBook, getSemanticSummary } from './bookSemanticAnalyzer.js'

/**
 * POST /api/ocr/handwriting-to-book 主流程
 */
export async function handwritingToBook(input) {
  const {
    teacherId,
    pageImages = [],
    bookJson: inputBookJson,
    workbuddyJson,
    title,
    subject,
    grade,
    level = '基础',
    saveToDb = true,
    enableSmartGenerator = false, // 可选：启用 SmartGenerator 增强
  } = input

  if (!teacherId?.trim()) throw new Error('缺少 teacherId')

  // ── Step 1: 视觉 OCR 提取 ──
  let bookJson = inputBookJson || workbuddyJson
  let ocrText = null
  let ocrProvider = bookJson ? 'workbuddy-json' : null

  if (!bookJson) {
    if (!pageImages?.length) {
      throw new Error('请提供 pageImages（PDF/图片各页 PNG Base64）或 bookJson / workbuddyJson')
    }
    const ocrResult = await processBookOcrImages(pageImages, { title, subject, grade, level })
    bookJson = { ...ocrResult.bookJson, ocrText: ocrResult.ocrText }
    ocrText = ocrResult.ocrText
    ocrProvider = ocrResult.provider
  }

  let content = ocrJsonToBookContent(bookJson, {
    title,
    grade,
    level,
    source: ocrProvider || 'import',
    ocrText: ocrText || bookJson.ocrText || bookJson.rawText,
  })

  // 水印清理（在语义分析前执行，避免水印干扰分类）
  let cleanStats = null
  if (countBookBlocks(content.chapters) > 0) {
    const cleaned = cleanBookChapters(content.chapters)
    content.chapters = cleaned.chapters
    cleanStats = cleaned.stats
  }

  // ── Step 2: 语义分析分类 ──
  let semanticStats = null
  if (countBookBlocks(content.chapters) > 0) {
    try {
      const result = await semanticAnalyzeBook({
        chapters: content.chapters,
        subject,
        title: content.title,
        grade: content.grade,
        level: content.level,
      })
      content.chapters = result.chapters
      semanticStats = result.stats
      console.log('[bookOcr] Step2 语义分析完成:', getSemanticSummary(semanticStats))
    } catch (semanticErr) {
      console.warn('[bookOcr] Step2 语义分析失败，保留原始标注', semanticErr)
    }
  }

  // ── Step 3: 智能匹配重组 ──
  let restructureStats = null
  if (countBookBlocks(content.chapters) > 0) {
    try {
      const beforeCount = countHandwritingBlocks(content.chapters)
      content.chapters = await intelligentRestructureWithAi({
        chapters: content.chapters,
        subject,
        title: content.title,
        grade: content.grade,
        level: content.level,
      })
      const afterCount = countHandwritingBlocks(content.chapters)
      restructureStats = { handwritingBlocksBefore: beforeCount, handwritingBlocksAfter: afterCount }
      console.log('[bookOcr] Step3 智能重组完成', restructureStats)
    } catch (restructureErr) {
      console.warn('[bookOcr] Step3 智能重组失败，保留语义分析结果', restructureErr)
    }
  }

  // ── Step 4: 排版视觉分层（LaTeX 纠错 + 格式校准）──
  // 注意：现在 format 在 restructure 之后执行，可以感知 handwriting 类型
  if (countBookBlocks(content.chapters) > 0) {
    try {
      content.chapters = await formatBookLayoutWithAi({
        chapters: content.chapters,
        subject,
        title: content.title,
        grade: content.grade,
        level: content.level,
      })
      // AI 排版后再次清理过度转义的 LaTeX
      content.chapters = content.chapters.map((ch) => ({
        ...ch,
        sections: (ch.sections || []).map((sec) => ({
          ...sec,
          blocks: (sec.blocks || []).map((b) => ({
            ...b,
            content: cleanOverEscapedLatex(b.content || ''),
          })),
        })),
      }))
    } catch (formatErr) {
      console.warn('[bookOcr] Step4 排版校准失败，保留重组结果', formatErr)
    }
  }

  if (countBookBlocks(content.chapters) === 0) {
    throw new Error('OCR 未识别到可用正文，请换更清晰的 PDF/图片重试')
  }

  // ── Step 5: 可选增强 — SmartGenerator ──
  let smartResult = null
  if (enableSmartGenerator && teacherId) {
    try {
      const { smartGenerateBook } = await import('./bookSmartGenerator.js')
      smartResult = await smartGenerateBook({
        title: content.title,
        subject,
        grade: content.grade,
        level: content.level,
        chapters: content.chapters,
        teacherId: teacherId.trim(),
        options: {
          preserveAllQuestions: true,
          generateDualVersion: true,
          augmentFromBank: true,
        },
      })
      // 用 SmartGenerator 的结果覆盖（如果有有效输出）
      if (smartResult?.previewChapters?.length) {
        content.chapters = smartResult.previewChapters
      }
      console.log('[bookOcr] Step5 SmartGenerator 增强完成')
    } catch (smartErr) {
      console.warn('[bookOcr] Step5 SmartGenerator 增强失败，使用前四步结果', smartErr)
    }
  }

  const record = {
    title: content.title,
    grade: content.grade,
    level: content.level,
    chapters: content.chapters,
    foreword: content.foreword,
    epilogue: content.epilogue,
    coverStyle: 'academic',
    layoutTemplate: 'classic',
  }

  const pipelineReport = {
    cleanStats,
    semanticSummary: getSemanticSummary(semanticStats),
    restructureStats,
    smartEnabled: !!smartResult,
  }

  if (saveToDb) {
    try {
      const saved = await saveBook(teacherId.trim(), record)
      return {
        book: saved,
        ...content,
        bookJson,
        ocrText,
        provider: ocrProvider,
        pipelineReport,
        smartResult: smartResult
          ? {
              adjustmentReport: smartResult.adjustmentReport,
              studentVersion: smartResult.studentVersion,
              teacherVersion: smartResult.teacherVersion,
            }
          : null,
      }
    } catch (saveErr) {
      console.error('[bookOcr] 识别成功但保存失败', saveErr)
      return {
        ...content,
        bookJson,
        ocrText,
        provider: ocrProvider,
        saveError: saveErr instanceof Error ? saveErr.message : '保存失败',
        pipelineReport,
        smartResult: smartResult
          ? {
              adjustmentReport: smartResult.adjustmentReport,
              studentVersion: smartResult.studentVersion,
              teacherVersion: smartResult.teacherVersion,
            }
          : null,
      }
    }
  }

  return {
    ...content,
    bookJson,
    ocrText,
    provider: ocrProvider,
    pipelineReport,
    smartResult: smartResult
      ? {
          adjustmentReport: smartResult.adjustmentReport,
          studentVersion: smartResult.studentVersion,
          teacherVersion: smartResult.teacherVersion,
        }
      : null,
  }
}
