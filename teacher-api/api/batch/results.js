// api/batch/results.js
// 获取批量拆题任务结果：从 batch_question_bank 读取已入库题目
// 支持 GET（JSON / CSV 导出）和 DELETE（清理任务）
// 统一走 batchTaskStore / supabaseLocal 兼容层（腾讯云 PostgreSQL）
import '../../server/applyUrlShim.js'
import { applyApiHeaders, handleOptions } from '../../server/apiResponse.js'
import { getBatchTask, countBatchQuestionsInBank } from '../../server/batch/batchTaskStore.js'
import { getSupabaseAdmin } from '../../server/supabaseLocal.js'

const BANK = 'batch_question_bank'

const QUESTION_FIELDS = [
  'id', 'batch_id', 'teacher_id', 'item_id', 'subject', 'grade',
  'knowledge_point', 'question_type', 'difficulty', 'content',
  'options', 'answer', 'analysis', 'geometry_desc', 'latex_blocks',
  'source', 'tags', 'sort_order', 'question_number', 'created_at',
].join(', ')

/** 按批次读取已入库题目（支持分页） */
async function fetchBankQuestions(batchId, { limit = 500, offset = 0 } = {}) {
  const admin = getSupabaseAdmin()
  const { data, error } = await admin
    .from(BANK)
    .select(QUESTION_FIELDS)
    .eq('batch_id', batchId)
    .order('sort_order', { ascending: true })
    .order('question_number', { ascending: true })
    .range(offset, offset + limit - 1)
  if (error) throw new Error(error.message)
  return data ?? []
}

/** 解析 options 字段（兼容字符串 JSON / 数组 / 对象三种形态） */
function normalizeOptions(raw) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') {
    // {A: '..', B: '..'} → [{label:'A', text:'..'}, ...]
    return Object.entries(raw).map(([label, text]) => ({ label, text: String(text) }))
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      return normalizeOptions(parsed)
    } catch {
      return []
    }
  }
  return []
}

function toQuestionView(row) {
  return {
    id: row.id,
    question_number: row.question_number ?? '',
    subject: row.subject ?? '数学',
    grade: row.grade ?? '',
    knowledge_point: row.knowledge_point ?? '未分类',
    question_type: row.question_type ?? '解答题',
    difficulty: row.difficulty ?? '中等',
    content: row.content ?? '',
    options: normalizeOptions(row.options),
    answer: row.answer ?? '暂无',
    analysis: row.analysis ?? '暂无',
    latex_blocks: Array.isArray(row.latex_blocks) ? row.latex_blocks : [],
    source: row.source ?? '批量拆题',
    tags: Array.isArray(row.tags) ? row.tags : [],
  }
}

function csvEscape(value) {
  const s = String(value ?? '').replace(/"/g, '""')
  return `"${s}"`
}

/** GET /api/batch/results?taskId=xxx&format=csv */
async function getResults(req, res) {
  const { taskId, format, teacherId } = req.query
  if (!taskId) {
    return res.status(400).json({ success: false, error: '缺少 taskId 参数', questions: [] })
  }

  // 1. 任务信息（对外 taskId = batch_id）
  const task = await getBatchTask(taskId).catch((err) => {
    console.error('[batch/results] getBatchTask 失败', { taskId, msg: err.message })
    return null
  })
  if (!task) {
    return res.status(404).json({ success: false, error: '任务不存在', taskId, questions: [] })
  }

  // 2. 权限校验：有 teacherId 时校验归属
  if (teacherId && task.teacher_id && String(task.teacher_id) !== String(teacherId)) {
    return res.status(403).json({ success: false, error: '无权访问该任务', questions: [] })
  }

  // 3. 统计 + 读取题目
  let questionCount = 0
  try {
    questionCount = await countBatchQuestionsInBank(taskId)
  } catch (err) {
    console.warn('[batch/results] 统计题目数失败', { taskId, msg: err.message })
  }

  let questions = []
  try {
    questions = (await fetchBankQuestions(taskId, { limit: 1000 })).map(toQuestionView)
  } catch (err) {
    console.error('[batch/results] 读取题目失败', { taskId, msg: err.message })
  }

  // 4. CSV 导出（UTF-8 BOM，Excel 可直接打开）
  if (format === 'csv' || format === 'excel') {
    const header = [
      '题号', '题型', '难度', '知识点', '题干', '选项',
      '答案', '解析', '来源', '标签',
    ]
    const rows = questions.map((q) => [
      q.question_number,
      q.question_type,
      q.difficulty,
      q.knowledge_point,
      q.content,
      q.options.map((o) => `${o.label ?? ''}.${o.text ?? ''}`).join(' | '),
      q.answer,
      q.analysis,
      q.source,
      q.tags.join(', '),
    ])
    const csv =
      '\uFEFF' +
      [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n')
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="task_${taskId}_questions.csv"`)
    return res.send(csv)
  }

  // 5. 默认返回 JSON
  return res.json({
    success: true,
    taskId: task.batch_id ?? task.id,
    status: task.status,
    fileName: task.file_name ?? '',
    questionCount,
    questions,
  })
}

/** DELETE /api/batch/results?taskId=xxx — 清理任务数据 */
async function deleteTask(req, res) {
  const { taskId } = req.query
  if (!taskId) return res.status(400).json({ success: false, error: '缺少 taskId 参数' })

  const admin = getSupabaseAdmin()
  const { error } = await admin.from(BANK).delete().eq('batch_id', taskId)
  if (error) {
    console.error('[batch/results] 清理题目失败', { taskId, msg: error.message })
    return res.status(500).json({ success: false, error: error.message })
  }
  return res.json({ success: true, message: '任务题目已清理' })
}

export default async function handler(req, res) {
  if (handleOptions(req, res)) return
  applyApiHeaders(req, res)
  try {
    if (req.method === 'GET') return await getResults(req, res)
    if (req.method === 'DELETE') return await deleteTask(req, res)
    return res.status(405).json({ success: false, error: 'Method not allowed' })
  } catch (err) {
    console.error('[batch/results] 处理异常', err)
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : '服务器内部错误',
      questions: [],
    })
  }
}
