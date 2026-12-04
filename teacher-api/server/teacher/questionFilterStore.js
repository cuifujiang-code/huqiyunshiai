/**
 * 学科网式题库深筛（直查本地 PostgreSQL 7.9 万题库）
 *
 * 与旧 listQuestions 的区别：
 * - 默认走 public 题库（批量导入的真题卷），不局限于当前教师个人录入
 * - 支持场景/题型/难度/分类/年份/地区/知识点树/关键词的真实 SQL 过滤
 * - 返回真实 usage_count（question_stats.total_attempts）与来源字段
 */
import pg from 'pg'

const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 5,
  idleTimeoutMillis: 30000,
})

const TYPE_ALIASES = {
  选择题: ['选择题', '单选题', '多选题'],
  单选题: ['选择题', '单选题'],
  多选题: ['选择题', '多选题'],
  填空题: ['填空题'],
  解答题: ['解答题', '计算题', '证明题', '综合题'],
}

/**
 * 脏题过滤（2026-11-28）：早期批量拆题 OCR 丢包，题干里全是【公式】占位符，
 * 或把整段解析塞进 content 字段。这类题在组卷页无法阅读，直接剔除。
 * - 【公式】占位符字数占比 > 10% → 废数据（线上 9013 道 / 11.38%）
 * - content 含【分析】【详解】【小问N详解】【点睛】等解析段 → 解析污染（1575 道）
 * - content 含 WMF 私用区乱码（U+F000~U+F0FF）→ 符号丢包不可读（2093 道）
 * - content 含分值残留（"1 分"/"(11分)"）→ 解答过程被当成题干（6025 道）
 * - content 以"即可/可得/综上所述"收尾或为试卷说明 → 解析碎片（68+24 道）
 */
const CLEAN_CONTENT_SQL = `COALESCE(q.content, '') !~ '【(分析|详解|解析|点睛|小问[0-9]+详解|小问[0-9]+答案)】'
  AND (length(COALESCE(q.content, '')) - length(replace(COALESCE(q.content, ''), '【公式】', '')))::float
      / NULLIF(length(COALESCE(q.content, '')), 0) <= 0.10
  AND COALESCE(q.content, '') !~ ('[' || chr(61440) || '-' || chr(61695) || ']')
  AND COALESCE(q.content, '') !~ '[0-9]+[[:space:]]*分'
  AND COALESCE(q.content, '') !~ '(即可|可得|综上所述)[;；。]?$'
  AND COALESCE(q.content, '') NOT LIKE '%所有答案必须写在答题卷上%'
  AND COALESCE(q.content, '') !~ '^.{0,12}解[:：]'
  AND COALESCE(q.content, '') NOT LIKE '%[/表格]%'`

// 斩草除根：原图丢失([图片:N])、公式损坏(【公式待补】)、废弃 supabase 死链的
// 半成品题，无论公私一律从搜索/组卷/筛选项中彻底排除，绝不让老师搜到半成品。
const UNUSABLE_SQL = `COALESCE(q.content, '') !~ '\\[图片[:：]?[0-9]+\\]'
  AND COALESCE(q.content, '') NOT LIKE '%[图片占位符]%'
  AND COALESCE(q.content, '') NOT LIKE '%【公式待补】%'
  AND COALESCE(q.content, '') NOT LIKE '%mvcdpeddwugpenvsegim.supabase.co%'
  AND COALESCE(q.content, '') NOT LIKE '%supabase%'
  AND COALESCE(q.options::text, '') NOT LIKE '%supabase%'
  AND COALESCE(q.analysis, '') NOT LIKE '%supabase%'
  AND COALESCE(q.content, '') NOT LIKE '%【公式】%'
  AND COALESCE(q.options::text, '') NOT LIKE '%【公式】%'
  AND COALESCE(q.analysis, '') NOT LIKE '%【公式】%'
  AND NOT (
    COALESCE(q.content, '') ~* '<img'
    AND length(btrim(regexp_replace(regexp_replace(COALESCE(q.content, ''), '<img[^>]*>', '', 'g'), '<[^>]+>', '', 'g'))) < 10
  )`

function like(value) {
  return `%${String(value).replace(/[\\%_]/g, (m) => '\\' + m)}%`
}

function buildWhere(filters) {
  const where = ['q.is_invalid = false', "(q.visibility = 'public' OR q.teacher_id = $1)"]
  // is_dirty=true 的题目（公式占位符字数占比>10% 的废题）无论公私一律强制过滤
  // 其余 CLEAN_CONTENT_SQL 只针对公共题库；老师自己的私有题保留（避免误杀）
  // 管理端可用 includeDirty=1 查看全量
  if (String(filters.includeDirty || '') !== '1') {
    where.push('q.is_dirty = false')
    where.push(`(q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL}))`)
    where.push(UNUSABLE_SQL)
  }
  const params = [String(filters.teacherId || '')]

  const push = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)) }
  const pushMulti = (sql, values) => {
    let out = sql
    for (const v of values) { params.push(v); out = out.replace('?', `$${params.length}`) }
    where.push(out)
  }

  if (filters.subject) push('q.subject = ?', String(filters.subject))
  if (filters.grade) push('q.grade = ?', String(filters.grade))

  if (filters.type && filters.type !== '全部') {
    const types = TYPE_ALIASES[filters.type] || [String(filters.type)]
    params.push(types)
    where.push(`q.question_type = ANY($${params.length})`)
  }
  if (filters.difficulty && filters.difficulty !== '全部') {
    push('q.difficulty = ?', String(filters.difficulty))
  }

  // 场景：按难度/来源映射到真实字段，不额外虚构一列
  if (filters.scene && filters.scene !== '全部') {
    if (filters.scene === '预习') where.push("q.difficulty = '基础'")
    else if (filters.scene === '作业') where.push("q.difficulty IN ('基础','中等')")
    else if (filters.scene === '考试') where.push("(q.difficulty = '拔高' OR q.source_type = 'zj_final_exam')")
  }

  // 分类：真题=浙江考情卷库来源；模拟=带考试标签；压轴题=拔高
  if (filters.category && filters.category !== '全部') {
    if (filters.category === '真题') where.push("q.source_type = 'zj_final_exam'")
    else if (filters.category === '模拟') where.push("q.tags && ARRAY['exam:联考','exam:月考','exam:期中','exam:期末']::text[]")
    else if (filters.category === '压轴题') where.push("q.difficulty = '拔高'")
  }

  if (filters.year && filters.year !== '全部') push('q.tags @> ARRAY[?]::text[]', `year:${filters.year}`)
  if (filters.region && filters.region !== '全部') push('q.tags @> ARRAY[?]::text[]', `region:${filters.region}`)

  const kps = Array.isArray(filters.knowledgePoints) ? filters.knowledgePoints.filter(Boolean) : []
  if (kps.length) {
    const clauses = []
    for (const kp of kps.slice(0, 12)) {
      pushMulti('(q.kp_path ILIKE ? OR q.knowledge_point ILIKE ? OR q.tags @> ARRAY[?]::text[])', [like(kp), like(kp), kp])
      clauses.push(where.pop())
    }
    where.push('(' + clauses.join(' OR ') + ')')
  }
  if (filters.keyword) {
    pushMulti('(q.search_text ILIKE ? OR q.content ILIKE ?)', [like(filters.keyword), like(filters.keyword)])
  }

  return { where: where.join(' AND '), params }
}

/**
 * 选项归一化：早期导入会把 A/B/C/D 全挤进一个字符串
 * （如 "A. 【公式】 B. 【公式】 C. 【公式】 D. 【公式】"），
 * 导致前端 Grid 只拿到 1 项、左右错位。这里按 A./B./C./D. 边界拆开。
 */
function normalizeOptions(value) {
  let arr = []
  if (Array.isArray(value)) arr = value.map((x) => String(x))
  else if (value && typeof value === 'object') arr = Object.values(value).map((x) => String(x))
  else if (typeof value === 'string' && value.trim()) arr = [value]

  const out = []
  for (const raw of arr) {
    const s = String(raw || '').trim()
    if (!s) continue
    const parts = s.split(/(?=(?:^|\s)[A-D][\.．、]\s)/g).map((x) => String(x).trim()).filter(Boolean)
    if (parts.length > 1) out.push(...parts)
    else out.push(s)
  }
  return out
}

function rowToItem(row) {
  return {
    id: row.id,
    // 归属字段：前端据此打「我的私有题 / 公共题库」徽章
    visibility: row.visibility || 'personal',
    teacher_id: row.teacher_id || '',
    content: row.content,
    options: normalizeOptions(row.options),
    answer: row.answer || '',
    analysis: row.analysis || '',
    question_type: row.question_type,
    difficulty: row.difficulty,
    source: row.source || '',
    source_type: row.source_type || '',
    subject: row.subject,
    grade: row.grade,
    knowledge_point: row.knowledge_point || '',
    kp_path: row.kp_path || '',
    topic_tag: row.topic_tag || '',
    tags: row.tags || [],
    usage_count: Number(row.usage_count) || 0,
    error_rate: Number(row.error_rate) || 0,
    created_at: row.created_at,
  }
}

export async function searchQuestionsDeep(filters = {}) {
  const page = Math.max(1, Number(filters.page) || 1)
  const pageSize = Math.min(50, Math.max(1, Number(filters.pageSize) || 12))
  const { where, params } = buildWhere({ ...filters, page: undefined, pageSize: undefined })
  const offset = (page - 1) * pageSize
  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM teacher_question_bank q WHERE ${where}`, params)
  const total = countRes.rows[0]?.total || 0
  const listRes = await pool.query(
    `SELECT q.id, q.visibility, q.teacher_id, q.content, q.options, q.answer, q.analysis, q.question_type, q.difficulty,
            q.source, q.source_type, q.subject, q.grade, q.knowledge_point, q.kp_path,
            q.topic_tag, q.tags, q.created_at,
            COALESCE(st.total_attempts, 0) AS usage_count,
            COALESCE(st.error_rate, 0) AS error_rate
       FROM teacher_question_bank q
       LEFT JOIN question_stats st ON st.question_id = q.id
      WHERE ${where}
      ORDER BY COALESCE(st.total_attempts, 0) DESC, q.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  )
  return {
    items: listRes.rows.map(rowToItem),
    total,
    page,
    pageSize,
    visibility: 'public',
    highlight: filters.keyword || '',
  }
}

/** 真实筛选项：从数据库中聚合，不写死 */
// 筛选项聚合要跑 5 个全表 COUNT（实测 7.7 秒）。
// 方案：定时把结果写进 question_filter_options 单行表，接口只读这一行（毫秒级）。
let __optsCache = null
let __optsCacheAt = 0
const OPTS_TTL_MS = 10 * 60 * 1000
let __refreshing = false

/** 读预计算表；表空则回退实时算一次并写回 */
export async function getQuestionFilterOptions() {
  if (__optsCache && Date.now() - __optsCacheAt < OPTS_TTL_MS) return __optsCache
  try {
    const r = await pool.query('SELECT payload, refreshed_at FROM question_filter_options WHERE id = 1')
    const row = r.rows[0]
    if (row && row.payload && Object.keys(row.payload).length) {
      __optsCache = row.payload
      __optsCacheAt = Date.now()
      return __optsCache
    }
  } catch { /* 表不存在则回退实时计算 */ }
  // 筛选项计数与深筛口径一致：同样剔除 OCR 废数据，避免"筛选项有数、点进去没题"
  const [types, difficulties, sources, tags, kpPaths] = await Promise.all([
    pool.query(`SELECT q.question_type AS value, COUNT(*)::int AS count FROM teacher_question_bank q WHERE q.is_invalid=false AND q.is_dirty=false AND (${UNUSABLE_SQL}) AND (q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL})) GROUP BY 1 ORDER BY 2 DESC LIMIT 20`),
    pool.query(`SELECT q.difficulty AS value, COUNT(*)::int AS count FROM teacher_question_bank q WHERE q.is_invalid=false AND q.is_dirty=false AND (${UNUSABLE_SQL}) AND (q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL})) GROUP BY 1 ORDER BY 2 DESC LIMIT 10`),
    pool.query(`SELECT q.source_type AS value, COUNT(*)::int AS count FROM teacher_question_bank q WHERE q.is_invalid=false AND q.is_dirty=false AND (${UNUSABLE_SQL}) AND (q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL})) GROUP BY 1 ORDER BY 2 DESC LIMIT 10`),
    pool.query(`SELECT t AS value, COUNT(*)::int AS count FROM teacher_question_bank q, UNNEST(q.tags) t WHERE q.is_invalid=false AND q.is_dirty=false AND (${UNUSABLE_SQL}) AND (q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL})) GROUP BY 1 ORDER BY 2 DESC LIMIT 400`),
    pool.query(`SELECT q.kp_path AS value, COUNT(*)::int AS count FROM teacher_question_bank q WHERE q.is_invalid=false AND q.is_dirty=false AND (${UNUSABLE_SQL}) AND (q.visibility <> 'public' OR (${CLEAN_CONTENT_SQL})) AND q.kp_path<>'' GROUP BY 1 ORDER BY 2 DESC LIMIT 300`),
  ])

  const tagRows = tags.rows
  const years = tagRows.filter((r) => /^year:\d{4}$/.test(r.value))
    .map((r) => ({ value: r.value.slice(5), count: r.count }))
  const regions = tagRows.filter((r) => /^region:/.test(r.value))
    .map((r) => ({ value: r.value.slice(7), count: r.count }))
  const examTags = tagRows.filter((r) => /^exam:/.test(r.value))
    .map((r) => ({ value: r.value.slice(5), count: r.count }))
  const topicTags = tagRows.filter((r) => !/^(year|region|exam|has_analysis):/.test(r.value)
    && !['zj_final_exam', '综合题型', '结构化提取', '含公式占位符'].includes(r.value))
    .slice(0, 60).map((r) => ({ value: r.value, count: r.count }))

  // 知识点树：用真实 kp_path 拆成「册 → 章」
  const treeMap = new Map()
  for (const r of kpPaths.rows) {
    const parts = String(r.value).split('/').map((s) => s.trim()).filter(Boolean)
    if (!parts.length) continue
    const chapter = parts[0]
    const node = parts[1] || chapter
    if (!treeMap.has(chapter)) treeMap.set(chapter, new Map())
    const nodes = treeMap.get(chapter)
    nodes.set(node, (nodes.get(node) || 0) + r.count)
  }
  const kpTree = Array.from(treeMap.entries())
    .map(([chapter, nodes]) => ({
      chapter,
      count: Array.from(nodes.values()).reduce((a, b) => a + b, 0),
      nodes: Array.from(nodes.entries()).map(([node, count]) => ({ value: node, count })).sort((a, b) => b.count - a.count).slice(0, 20),
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)

  const result = {
    types: types.rows,
    difficulties: difficulties.rows,
    sources: sources.rows,
    years,
    regions,
    examTags,
    topicTags,
    kpTree,
    total: Number(types.rows.reduce((s, r) => s + r.count, 0)) || 0,
  }
  __optsCache = result
  __optsCacheAt = Date.now()
  // 顺手写回预计算表（失败不影响本次返回）
  pool.query(
    `INSERT INTO question_filter_options (id, payload, refreshed_at) VALUES (1, $1::jsonb, now())
     ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, refreshed_at = now()`,
    [JSON.stringify(result)],
  ).catch(() => {})
  return result
}

/** 定时刷新（进程内每 10 分钟一次；不进请求路径） */
export async function refreshFilterOptionsCache() {
  if (__refreshing) return
  __refreshing = true
  __optsCache = null
  __optsCacheAt = 0
  try {
    await getQuestionFilterOptions()
    console.log('[filterOptions] 预计算完成')
  } catch (e) {
    console.warn('[filterOptions] 预计算失败', e?.message || e)
  } finally {
    __refreshing = false
  }
}

/**
 * 运营口径：脏题（is_dirty=true）分布统计，按年份/地区/来源/题型/学科。
 * 供题库管理页与运营后台排期修复使用，只读、不暴露题干。
 */
export async function getDirtyQuestionStats() {
  const [totalRes, yearRes, regionRes, sourceRes, sourceTypeRes, typeRes, subjectRes, visRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false`),
    pool.query(`SELECT COALESCE((SELECT t FROM UNNEST(tags) t WHERE t LIKE 'year:%' LIMIT 1),'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE((SELECT t FROM UNNEST(tags) t WHERE t LIKE 'region:%' LIMIT 1),'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE(NULLIF(source,''),'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE(NULLIF(source_type,''),'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE(question_type,'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE(subject,'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT COALESCE(visibility,'未标注') AS value, COUNT(*)::int AS count FROM teacher_question_bank WHERE is_dirty=true AND is_invalid=false GROUP BY 1 ORDER BY 2 DESC`),
  ])
  const rows = (r) => (r.rows || []).map((x) => ({ value: x.value, count: x.count }))
  return {
    total: totalRes.rows[0]?.count || 0,
    byYear: rows(yearRes), byRegion: rows(regionRes), bySource: rows(sourceRes),
    bySourceType: rows(sourceTypeRes), byType: rows(typeRes), bySubject: rows(subjectRes),
    byVisibility: rows(visRes),
  }
}
