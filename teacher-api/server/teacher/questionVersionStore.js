const VERSION_TABLE = 'question_versions'
const QUESTION_TABLE = 'teacher_question_bank'

/**
 * 参与版本控制的全部可编辑字段
 * 修复：旧实现只快照 content/answer/analysis，恢复后选项/知识点/难度/公式块/标签全部丢失
 */
const SNAPSHOT_FIELDS = [
  'content',
  'answer',
  'analysis',
  'options',
  'question_type',
  'difficulty',
  'knowledge_point',
  'knowledge_point_ids',
  'latex_blocks',
  'tags',
  'subject',
  'grade',
  'source',
  'textbook_version',
  'ability_dimension',
  'suitable_stage',
  'estimated_time',
  'topic_group',
  'topic_tag',
  'visibility',
]

// 表列缓存：运行时动态检测真实表结构，避免假设列存在导致 insert 失败
const columnCache = new Map()

// 原生 pg 直查 information_schema（兼容层 safeIdent 无法处理 schema.table 点号）
async function getTableColumns(table) {
  if (columnCache.has(table)) return columnCache.get(table)
  let pg = null
  try {
    const pgModule = await import('pg')
    const { Pool } = pgModule.default ?? pgModule
    pg = new Pool({
      host: process.env.PG_HOST || '127.0.0.1',
      port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE || 'teacherapi',
      user: process.env.PG_USER || 'teacherapi',
      password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
      connectionTimeoutMillis: 5000,
      max: 1,
    })
    const r = await pg.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = $1",
      [table],
    )
    const columns = new Set(r.rows.map((x) => x.column_name))
    columnCache.set(table, columns)
    return columns
  } catch (err) {
    console.warn('[questionVersionStore] 表结构检测失败', { table, msg: err.message })
    return new Set(['content', 'answer', 'analysis']) // 保守回退核心三字段
  } finally {
    if (pg) await pg.end().catch(() => {})
  }
}

/** 从 SNAPSHOT_FIELDS 中过滤出表真实存在的列 */
async function filterExistingFields(table, fields) {
  try {
    const columns = await getTableColumns(table)
    return fields.filter((f) => columns.has(f))
  } catch (err) {
    console.warn('[questionVersionStore] 表结构检测失败，回退核心字段', { table, msg: err.message })
    return ['content', 'answer', 'analysis'].filter((f) => fields.includes(f))
  }
}

export async function archiveQuestionVersion(admin, questionId, editorId, snapshot) {
  const { data: maxRow, error: maxErr } = await admin
    .from(VERSION_TABLE)
    .select('version_number')
    .eq('question_id', questionId)
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (maxErr) throw new Error(maxErr.message)

  const version_number = (maxRow?.version_number ?? 0) + 1
  const row = {
    question_id: questionId,
    version_number,
    editor_id: editorId,
  }
  const existingFields = await filterExistingFields(VERSION_TABLE, SNAPSHOT_FIELDS)
  for (const field of existingFields) {
    if (snapshot?.[field] !== undefined && snapshot[field] !== null) row[field] = snapshot[field]
  }

  const { error } = await admin.from(VERSION_TABLE).insert(row)
  if (error) throw new Error(error.message)
  return version_number
}

export async function listQuestionVersions(admin, teacherId, questionId) {
  const { data: owned, error: ownErr } = await admin
    .from(QUESTION_TABLE)
    .select('id')
    .eq('id', questionId)
    .eq('teacher_id', teacherId)
    .maybeSingle()
  if (ownErr) throw new Error(ownErr.message)
  if (!owned) throw new Error('题目不存在或无权访问')

  const existingFields = await filterExistingFields(VERSION_TABLE, SNAPSHOT_FIELDS)
  const { data, error } = await admin
    .from(VERSION_TABLE)
    .select(`id, question_id, version_number, ${existingFields.join(', ')}, editor_id, created_at`)
    .eq('question_id', questionId)
    .order('version_number', { ascending: false })
  if (error) throw new Error(error.message)
  return data ?? []
}

export async function restoreQuestionVersion(admin, teacherId, questionId, versionId) {
  const { data: question, error: qErr } = await admin
    .from(QUESTION_TABLE)
    .select(`id, ${SNAPSHOT_FIELDS.join(', ')}`)
    .eq('id', questionId)
    .eq('teacher_id', teacherId)
    .maybeSingle()
  if (qErr) throw new Error(qErr.message)
  if (!question) throw new Error('题目不存在或无权访问')

  const { data: version, error: vErr } = await admin
    .from(VERSION_TABLE)
    .select('*')
    .eq('id', versionId)
    .eq('question_id', questionId)
    .maybeSingle()
  if (vErr) throw new Error(vErr.message)
  if (!version) throw new Error('版本不存在')

  // 恢复前先归档当前状态（防止恢复后不可逆）
  await archiveQuestionVersion(admin, questionId, teacherId, question)

  const now = new Date().toISOString()
  const existingFields = await filterExistingFields(QUESTION_TABLE, SNAPSHOT_FIELDS)
  const patch = { updated_at: now }
  for (const field of existingFields) {
    if (version[field] !== undefined && version[field] !== null) patch[field] = version[field]
  }

  // 恢复后重建 search_text（内容/答案/解析/选项变化会影响检索）
  const { buildQuestionSearchText } = await import('./questionSearch.js')
  patch.search_text = buildQuestionSearchText(patch)

  const { data: updated, error: uErr } = await admin
    .from(QUESTION_TABLE)
    .update(patch)
    .eq('id', questionId)
    .eq('teacher_id', teacherId)
    .select('*')
    .single()
  if (uErr) throw new Error(uErr.message)
  return updated
}
