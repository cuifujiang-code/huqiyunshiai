/**
 * 教辅书生成 · 后台 worker（三阶段：解析 → AI 拆解 → 排版导出）
 *
 * 复用搬迁后的 MVP 引擎，逐阶段回调 onProgress 驱动前端进度面板。
 * 每一步都落 textbook_docs（进度 + 最终 doc/markdown/layout），
 * 即使 PM2 重启，前端也能从 DB 恢复最终状态。
 */

import fs from 'node:fs'
import path from 'node:path'
import { parseManuscript } from './parseManuscript.js'
import { structureWithAI } from './structureWithAI.js'
import { docToFullMarkdown, docToLayout } from './docToMarkdown.js'
import { exportToDocx } from './exportDocx.js'
import { docxBufferToMarkdown } from './docxToMarkdown.js'
import { parseLossless, tiptapToTextbookDoc } from './losslessDocxParser.js'
import * as taskStore from './textbookTaskStore.js'
import * as docStore from './textbookDocStore.js'

const STORAGE_ROOT = process.env.TEXTBOOK_STORAGE_ROOT || '/var/teacher-api/storage/textbook'
const DOCX_SUBDIR = 'docx'

function safeName(s) {
  return String(s || '教辅讲义').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
}

/**
 * 收集"待核对"题目：missingAnswer=true 或答案可疑的题目
 * 返回精简列表给前端右侧核对区渲染。
 */
function collectReviewItems(doc) {
  const items = []
  const push = (q, source, location) => {
    if (!q) return
    if (q.missingAnswer || !String(q.answer || '').trim() || q.needsReview) {
      items.push({
        id: q.id || '',
        stem: String(q.stem || '').slice(0, 200),
        answer: q.answer || '',
        qtype: q.qtype || '',
        source,           // example | exercise
        location,         // 第N章/节/专题
        reason: q.missingAnswer ? '原文缺失答案' : '答案需复核',
      })
    }
  }
  for (let i = 0; i < (doc.chapters || []).length; i++) {
    const ch = doc.chapters[i]
    for (let j = 0; j < (ch.sections || []).length; j++) {
      const sec = ch.sections[j]
      for (const tp of sec.topics || []) {
        const loc = `${ch.title} / ${sec.title}${tp.title ? ' / ' + tp.title : ''}`
        for (const b of tp.blocks || []) {
          if (b.type === 'example') push(b.question, 'example', loc)
        }
      }
    }
  }
  for (const ex of doc.exercises || []) push(ex, 'exercise', '课后练习')
  return items
}

/**
 * 运行完整流水线
 * @param {object} params
 *   taskId, teacherId, fileName, sourceType(md|docx), fileBuffer(Buffer 或 null),
 *   rawText(string, md 直接用), withExerciseAnswers(boolean)
 * @param {(patch)=>void} onProgress
 */
export async function runTextbookPipeline(params, onProgress = () => {}) {
  const {
    taskId, teacherId = '', fileName = '', sourceType = 'md',
    fileBuffer = null, rawText = '', withExerciseAnswers = false,
  } = params

  const report = (stage, progress, message, status) => {
    taskStore.updateProgress(taskId, { stage, progress, message, status })
    docStore.updateProgress(taskId, { stage, progress, message, status }).catch(() => {})
    onProgress({ stage, progress, message })
  }

  try {
    // ── Stage 1: 解析 ──
    report('parse', 12, '正在解析文档结构与公式…', 'processing')
    let markdown = ''
    let preStats = {}
    let doc = null
    let debug = { provider: 'lossless-engine', parseLevel: 'ooxml-direct' }
    let lossless = null

    if (sourceType === 'docx') {
      if (!fileBuffer?.length) throw new Error('Word 文件内容为空')
      // 【无损路径】OOXML 直读：MathType OLE→LaTeX，例题/配图按版面归位，不丢正文。
      // 仅在显式关闭（DISABLE_LOSSLESS_DOCX=1）时才回退老 mammoth+AI 路径。
      if (process.env.DISABLE_LOSSLESS_DOCX !== '1') {
        const assetDir = path.join(STORAGE_ROOT, 'assets', taskId)
        lossless = parseLossless(fileBuffer, { fileName, saveAssetsDir: assetDir })
        const fsync = lossless.stats?.formula_stats || {}
        if (!lossless.tiptap?.content?.length) throw new Error('无损解析未产出任何正文节点')
        doc = tiptapToTextbookDoc(lossless.tiptap, { title: fileName.replace(/\.docx?$/i, ''), teacherId, fileName, assetDir })
        preStats = {
          engine: 'lossless-ooxml',
          examples: lossless.stats.examples,
          formulas: lossless.stats.formulas,
          oleConverted: fsync.ok || 0,
          oleFailed: fsync.fail || 0,
          images: lossless.stats.images,
          nodes: lossless.tiptap.content.length,
        }
        // Tiptap 完整结构落库字段
        doc.tiptap = lossless.tiptap
        doc.assetBase = `/api/textbook/assets/${taskId}`
        report('parse', 30, `无损解析完成：${lossless.stats.examples} 道例题 / ${lossless.stats.formulas} 处公式 / ${lossless.stats.images} 张配图`)
      }
    }

    if (!doc) {
      // 老路径（Markdown 或 DOCX 回退）：mammoth → markdown → AI 结构化
      if (sourceType === 'docx') {
        const res = await docxBufferToMarkdown(fileBuffer, { fileName })
        markdown = res.markdown
        preStats = res.stats
      } else {
        markdown = String(rawText || '')
        if (!markdown.trim()) throw new Error('Markdown 内容为空')
      }
      const parsed = parseManuscript(markdown, fileName)
      if (!parsed.stats.blocks) throw new Error('文档未解析出任何正文段落')
      report('parse', 30, `已识别 ${parsed.stats.chapters} 章 / ${parsed.stats.blocks} 个语义段，准备 AI 拆解…`)
      report('extract', 42, 'AI 正在提取知识点与例题，讲练分离…')
      const ai = await structureWithAI(parsed)
      doc = ai.doc
      debug = ai.debug
    }

    doc.meta = {
      ...(doc.meta || {}),
      teacherId,
      source: { fileName, importedAt: new Date().toISOString() },
    }
    const reviewItems = collectReviewItems(doc)
    report('extract', 72, `${debug?.provider === 'lossless-engine' ? '无损解析' : 'AI 结构化'}完成：${doc.chapters?.length || 0} 章，${reviewItems.length} 题待核对`)

    // 中间态 doc 落库（此时前端即可预览）
    await docStore.upsertDoc(taskId, {
      status: 'processing',
      stage: 'extract',
      progress: 72,
      message: 'AI 结构化完成，正在排版导出…',
      title: doc.meta?.title || '教辅讲义',
      subject: doc.meta?.subject || '数学',
      grade: doc.meta?.grade || '',
      source_type: sourceType,
      file_name: fileName,
      doc,
      markdown: docToFullMarkdown(doc, { withExerciseAnswers }),
      layout: docToLayout(doc),
      with_exercise_answers: withExerciseAnswers,
    }, { teacherId })

    // ── Stage 3: 导出 Word ──
    report('export', 82, '正在渲染 LaTeX 为原生公式并生成 Word…')
    const fullMd = docToFullMarkdown(doc, { withExerciseAnswers })
    const layout = docToLayout(doc)
    const title = safeName(doc.meta?.title || '教辅讲义')
    const docxDir = path.join(STORAGE_ROOT, DOCX_SUBDIR)
    fs.mkdirSync(docxDir, { recursive: true })
    const docxPath = path.join(docxDir, `${taskId}_${title}.docx`)

    const res = await exportToDocx({
      markdown: [
        '---', `title: ${doc.meta?.title || '教辅讲义'}`,
        `grade: ${doc.meta?.grade || ''}`, '---', '', fullMd,
      ].join('\n'),
      filename: `${title}.docx`,
      layout,
      outPath: docxPath,
      // 【图片路径兜底】把 markdown 里残留的 /api/... URL 替换为本地绝对路径，杜绝 pandoc "does not exist"
      assetDir: lossless?.assetDir || path.join(STORAGE_ROOT, 'assets', taskId),
      storageRoot: STORAGE_ROOT,
    })

    // ── 完成：落库 + 内存置 success ──
    await docStore.upsertDoc(taskId, {
      status: 'success',
      stage: 'done',
      progress: 100,
      message: '教辅书生成完成',
      doc,
      markdown: fullMd,
      layout,
      docx_path: docxPath,
      error: null,
    }, { teacherId })

    const result = {
      taskId,
      title: doc.meta?.title || '教辅讲义',
      chapters: (doc.chapters || []).length,
      examples: countExamples(doc),
      exercises: (doc.exercises || []).length,
      reviewItems,
      debug: { provider: debug.provider, parseLevel: debug.parseLevel, preStats },
    }
    taskStore.markSuccess(taskId, result)
    report('done', 100, '生成完成', 'success')
    return result
  } catch (err) {
    const msg = err?.message || String(err)
    console.error('[textbookPipeline] 失败:', { taskId, msg })
    await docStore.updateProgress(taskId, { status: 'failed', stage: 'failed', error: msg, message: msg }).catch(() => {})
    taskStore.markFailed(taskId, msg)
    onProgress({ stage: 'failed', progress: 0, message: msg })
    throw err
  }
}

function countExamples(doc) {
  let n = 0
  for (const ch of doc.chapters || []) {
    for (const sec of ch.sections || []) {
      for (const tp of sec.topics || []) {
        for (const b of tp.blocks || []) if (b.type === 'example') n++
      }
    }
  }
  return n
}
