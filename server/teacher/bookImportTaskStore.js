/**
 * 辅导书 Word 导入 —— 后端异步清洗任务
 *
 * ⚠️ 为什么复用 `batch_decompose_tasks` 表？
 *    该表已有完整的「任务表 + 状态机 + worker + 轮询 + 重试」体系，
 *    用 meta.task_kind 区分任务类型即可，**零 migration、零新表**。
 *
 * ⚠️ 为什么本文件自包含、不复用 `batchTaskStore.js` 的函数？
 *    **服务器版与本地版的 batchTaskStore 导出不一致**：
 *      · 服务器版没有 `sanitizeAnalysisText` 依赖（本地版有）
 *      · 服务器版没有 `markBatchCompleted`（用 finalizeBatchTaskFromDatabase 代替）
 *    依赖它会在生产环境直接 SyntaxError 导致整条路由挂掉。
 *    这里只依赖**表名与字段**，自己实现所需的 5 个小函数 → 两端行为完全一致。
 *
 * 清洗流水线（全部在后端执行，前端只负责提交与轮询）：
 *   1. 水印关键词过滤          bookDocxClean.js
 *   2. 浮动广告文本框剔除      bookDocxPreprocess.js
 *   3. 公式识别转 LaTeX        ommlToLatex.js
 *   4. 清除多余空行与分页标记  bookDocxClean.js
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getSupabaseAdmin } from '../supabaseAdmin.js'
import { runInBackground } from '../runInBackground.js'
import { importDocxBuffer } from './docxImportService.js'

const TASKS = 'batch_decompose_tasks'
export const BOOK_IMPORT_TASK_KIND = 'book_import'

const IMPORT_DIR = process.env.BOOK_IMPORT_DIR
  || path.join(process.cwd(), 'storage', 'book-import')

function nowIso() {
  return new Date().toISOString()
}

/* ------------------------------------------------------------------ */
/* 任务表基础操作（自包含，不依赖 batchTaskStore）                     */
/* ------------------------------------------------------------------ */

async function insertTask({ batchId, teacherId, fileName, meta }) {
  const admin = getSupabaseAdmin()
  const { error } = await admin.from(TASKS).insert({
    batch_id: batchId,
    teacher_id: teacherId,
    file_name: fileName || '',
    subject: '辅导书',              // 便于列表接口排除本类任务
    grade: '',
    status: 'pending',
    total_items: 0,
    completed_items: 0,
    total_questions: 0,
    imported_questions: 0,
    meta: meta || {},
    created_at: nowIso(),
    updated_at: nowIso(),
  })
  if (error) throw new Error(error.message)
}

async function selectTask(batchId) {
  const admin = getSupabaseAdmin()
  const { data, error } = await admin
    .from(TASKS).select('*').eq('batch_id', batchId).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

async function updateTask(batchId, patch) {
  const admin = getSupabaseAdmin()
  const { error } = await admin
    .from(TASKS).update({ ...patch, updated_at: nowIso() })
    .eq('batch_id', batchId)
  if (error) throw new Error(error.message)
}

/* ------------------------------------------------------------------ */
/* 源文件落盘 / 读取（不把大 base64 存进数据库）                       */
/* ------------------------------------------------------------------ */

async function persistImportSource(teacherId, fileName, fileBase64) {
  await fs.mkdir(IMPORT_DIR, { recursive: true })
  const safeName = String(fileName || 'import.docx').replace(/[^\w.\-]+/g, '_').slice(-80)
  const rel = path.join(teacherId, `${Date.now()}_${safeName}`)
  const abs = path.join(IMPORT_DIR, rel)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, Buffer.from(String(fileBase64), 'base64'))
  return rel
}

async function readImportSource(relPath) {
  const abs = path.join(IMPORT_DIR, relPath)
  const buffer = await fs.readFile(abs)
  const fileName = path.basename(abs).replace(/^\d+_/, '')
  return { fileName, buffer }
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                             */
/* ------------------------------------------------------------------ */

/** 创建导入任务（立即返回 taskId，清洗在后台跑） */
export async function createBookImportTask({ teacherId, fileName, fileBase64 }) {
  if (!teacherId) throw new Error('缺少 teacherId')
  if (!fileBase64) throw new Error('缺少 DOCX 文件数据')

  const batchId = `book_${randomUUID()}`
  const storagePath = await persistImportSource(teacherId, fileName, fileBase64)

  await insertTask({
    batchId,
    teacherId,
    fileName: fileName || 'import.docx',
    meta: {
      task_kind: BOOK_IMPORT_TASK_KIND,
      storage_path: storagePath,
      chapters: null,
      clean_stats: null,
    },
  })

  return { taskId: batchId }
}

/** 启动后台清洗 */
export async function startBookImportTask(taskId, teacherId) {
  const task = await getBookImportTask(taskId, teacherId)
  if (!task) throw new Error('任务不存在或无权访问')

  await updateTask(taskId, { status: 'pending', error_message: null })
  await updateTask(taskId, { status: 'running', error_message: null })

  runInBackground(() => runBookImportWorker(taskId, teacherId))
  return { ok: true, taskId, status: 'running' }
}

/** worker：执行清洗 → 回写结果到 meta */
export async function runBookImportWorker(taskId, teacherId) {
  try {
    const task = await getBookImportTask(taskId, teacherId)
    if (!task) throw new Error('任务不存在')

    const meta = task.meta || {}
    const storagePath = meta.storage_path
    if (!storagePath) throw new Error('任务缺少源文件')

    const { fileName, buffer } = await readImportSource(storagePath)
    const result = await importDocxBuffer(buffer, fileName)

    await updateTask(taskId, {
      meta: {
        ...meta,
        chapters: result.chapters ?? [],
        clean_stats: result.cleanStats ?? {},
        clean_summary: result.cleanSummary ?? '',
        image_count: result.imageCount ?? 0,
        formula_count: result.formulaCount ?? 0,
        formula_images_extracted: result.formulaImagesExtracted ?? 0,
        formula_images_converted_to_png: result.formulaImagesConvertedToPng ?? 0,
      },
      status: 'completed',
    })

    console.log('[bookImport] 清洗完成', { taskId, chapters: result.chapters?.length })
    return { ok: true, taskId }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[bookImport] 清洗失败', message)
    await updateTask(taskId, { status: 'failed', error_message: message }).catch(() => {})
    return { ok: false, taskId, error: message }
  }
}

/** 取任务（带归属校验 + 类型校验） */
export async function getBookImportTask(taskId, teacherId) {
  const task = await selectTask(taskId)
  if (!task) return null
  if (task.teacher_id !== teacherId) return null
  if (task.meta?.task_kind !== BOOK_IMPORT_TASK_KIND) return null
  return task
}

/** 轮询用的进度视图 */
export function formatBookImportProgress(task) {
  const meta = task.meta || {}
  const done = task.status === 'completed'
  return {
    taskId: task.batch_id,
    status: task.status,
    error_message: task.error_message || '',
    file_name: task.file_name || '',
    created_at: task.created_at,
    updated_at: task.updated_at,
    chapters: done ? (meta.chapters ?? []) : null,
    cleanStats: done ? (meta.clean_stats ?? null) : null,
    cleanSummary: done ? (meta.clean_summary ?? '') : '',
    imageCount: done ? (meta.image_count ?? 0) : 0,
    formulaCount: done ? (meta.formula_count ?? 0) : 0,
    formulaImagesExtracted: done ? (meta.formula_images_extracted ?? 0) : 0,
    formulaImagesConvertedToPng: done ? (meta.formula_images_converted_to_png ?? 0) : 0,
  }
}
