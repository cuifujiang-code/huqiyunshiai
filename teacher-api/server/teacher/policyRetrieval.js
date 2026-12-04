/**
 * 政策与规则库检索 + 规划硬约束校验（全学段 / 全科 / 全国通用）
 *
 * 服务器未安装 pgvector，且无 embedding API，因此采用确定性 RAG：
 *   - 官方政策正文分片（rule / timeline / general_rule），按省份 + 学段 + 学科过滤
 *   - 结构化专业选科要求（school / major / required_subjects）
 *   - 全科通用选科限制（general_requirement，如「物理+化学」覆盖统计）
 * 检索结果同时喂给 AI Prompt 与代码级校验器；违规规划会被拦截并重写。
 *
 * 关键：province='全国' 的条目对所有省份生效，避免为每省重复维护通用规则。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

const SUBJECT_ALIAS = { 政治: '思想政治', 生物: '生物学' }
const norm = (s) => SUBJECT_ALIAS[String(s || '').trim()] || String(s || '').trim()

/**
 * 从家长填写的档案动态解析适用范围。
 * province 优先取显式 province，再取 region（原字段），默认浙江。
 * grade_level 把「高一/高二/高三」归一为「高中」，「初一/初二/初三」归一为「初中」。
 */
export function resolveScope(profile = {}) {
  const rawProvince = String(profile.province || profile.region || profile.location || '浙江').trim()
  const province = rawProvince
    .replace(/(省|市|自治区|特别行政区|壮族|回族|维吾尔)$/g, '')
    .replace(/^中国/, '') || '浙江'
  const rawGrade = String(profile.grade_level || profile.grade || '高中').trim()
  let gradeLevel = '高中'
  if (/小学/.test(rawGrade)) gradeLevel = '小学'
  else if (/初一|初二|初三|初中/.test(rawGrade)) gradeLevel = '初中'
  else if (/高一|高二|高三|高中/.test(rawGrade)) gradeLevel = '高中'
  const subject = String(profile.subject || profile.subject_name || '不限').trim() || '不限'
  const cohort = String(profile.cohort || '2027+')
  return { province, gradeLevel, subject, cohort }
}

function selectedSubjects(profile) {
  const sp = profile?.subject_plan || {}
  return Array.from(new Set([
    ...(Array.isArray(sp.first_choice) ? sp.first_choice : []),
    ...(Array.isArray(sp.second_choice) ? sp.second_choice : []),
  ].map(norm).filter(Boolean)))
}

function targetList(profile) {
  const raw = profile?.target_colleges
  if (Array.isArray(raw)) {
    return raw.map((t) => ({
      school: String(t?.university || t?.school || '').trim(),
      major: String(t?.major || t?.major_name || '').trim(),
    })).filter((t) => t.school)
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [{ school: raw.trim(), major: '' }]
  }
  return []
}

/**
 * 检索政策上下文。
 * @returns {{contexts:string[], rules:Array, selected:string[], targets:Array,
 *            policyText:string, scope:object}}
 */
export async function retrievePolicy(profile = {}) {
  const contexts = []
  const rules = []
  const targets = targetList(profile)
  const selected = selectedSubjects(profile)
  const scope = resolveScope(profile)
  const { province, gradeLevel } = scope

  try {
    const base = await pool.query(
      `SELECT title, content, source_url, category, province, grade_level, subject
       FROM policy_knowledge
       WHERE category IN ('rule','timeline','general_rule')
         AND (province = $1 OR province = '全国')
         AND grade_level = $2
       ORDER BY CASE category WHEN 'rule' THEN 0 WHEN 'general_rule' THEN 1 ELSE 2 END,
                crawled_at DESC
       LIMIT 6`,
      [province, gradeLevel],
    )
    for (const r of base.rows) {
      const place = r.province === '全国' ? '全国通用' : r.province
      contexts.push(`【${r.title}｜${place}｜${r.grade_level}】${r.content}（来源：${r.source_url || '官方'}）`)
    }
  } catch (e) {
    console.warn('[policy] 政策正文检索失败', e.message)
  }

  // 全科通用选科限制：如「物理+化学」在全部专业中的覆盖比例、地面是否需选科等。
  // 这类条目由爬虫从官方发布页抽取 + 全库聚合生成，province='全国'，对所有学科生效。
  try {
    const general = await pool.query(
      `SELECT title, content, subject, source_url FROM policy_knowledge
       WHERE category = 'general_requirement'
         AND (province = $1 OR province = '全国') AND grade_level = $2
       ORDER BY crawled_at DESC LIMIT 8`,
      [province, gradeLevel],
    )
    for (const r of general.rows) {
      contexts.push(`【通用选科限制｜${r.subject}】${r.content}（来源：${r.source_url || '官方发布页'}）`)
    }
  } catch (e) {
    console.warn('[policy] 通用选科限制检索失败', e.message)
  }

  for (const target of targets) {
    try {
      // 先按专业关键词精确匹配；没有则用该校全部专业条目做覆盖统计
      const q = await pool.query(
        `SELECT school, major, required_subjects, content, source_url, province, grade_level
         FROM policy_knowledge
         WHERE category = 'major_requirement' AND school ILIKE $1
           AND (province = $2 OR province = '全国') AND grade_level = $3
         ORDER BY crawled_at DESC LIMIT 400`,
        [`%${target.school}%`, province, gradeLevel],
      )
      if (!q.rows.length) continue
      const majorKey = target.major.replace(/[（(].*$/, '').trim()
      let matched = majorKey
        ? q.rows.filter((r) => String(r.major).includes(majorKey) || majorKey.includes(String(r.major)))
        : []
      if (!matched.length) matched = q.rows
      // 去重：同一要求只保留一条代表
      const seen = new Set()
      const picked = []
      for (const r of matched) {
        const key = (r.required_subjects || []).join('+') || '不限'
        if (seen.has(key)) continue
        seen.add(key)
        picked.push(r)
        if (picked.length >= 4) break
      }
      for (const r of picked) {
        const required = (r.required_subjects || []).map(norm)
        const missing = required.filter((s) => !selected.includes(s))
        const item = {
          school: r.school, major: r.major, required, missing,
          content: r.content, source_url: r.source_url,
          eligible: missing.length === 0,
        }
        rules.push(item)
        contexts.push(
          `【选科硬约束】${r.school} · ${r.major}：${required.length ? required.join('+') + '（均须选考）' : '不提科目要求（任意3科）'}。` +
          `当前学生选科【${selected.join('+') || '未填'}】，${missing.length ? `缺少 ${missing.join('+')}，不具备报考资格` : '满足报考资格'}。` +
          `（来源：${r.source_url || `${province}官方考试院`}）`,
        )
      }
      // 找一个同校不限选科专业，供违规时给出合规替代方案
      const free = q.rows.find((r) => (r.required_subjects || []).length === 0 && !String(r.major).includes(majorKey))
      if (free) rules.push({ school: free.school, major: free.major, required: [], missing: [], eligible: true, alternative: true, content: free.content, source_url: free.source_url })
    } catch (e) {
      console.warn('[policy] 院校要求检索失败', target.school, e.message)
    }
  }

  const place = province === '全国' ? '全国通用' : province
  const policyText = contexts.length
    ? contexts.slice(0, 12).join('\n')
    : `（政策知识库暂无命中；规划须提示家长以${place}${gradeLevel}官方政策为准，不得编造选科要求）`
  return { contexts, rules, selected, targets, policyText, scope }
}

/** 把检索结果注入 AI Prompt（省份/学段/学科全部动态） */
export function buildPolicyPrompt(retrieval, profile) {
  const scope = retrieval?.scope || resolveScope(profile || {})
  const place = scope.province === '全国' ? '全国通用' : `${scope.province}省（区、市）`
  const violations = (retrieval?.rules || []).filter((r) => !r.eligible && !r.alternative)
  return `
【政策硬约束 · 必须遵守，来自${place}${scope.gradeLevel}官方政策知识库】
适用范围：省份=${scope.province}，学段=${scope.gradeLevel}，学科=${scope.subject}，版本=${scope.cohort}
${retrieval?.policyText || ''}

1. 规划必须适用于 ${scope.cohort} 届及以后，禁止引用旧版选科/升学要求。
2. 若目标专业要求某科目而学生未选，禁止继续把该专业作为可达目标；必须在 roadmap_summary 开头写入
   "【选科合规】"+目标学校专业+缺什么科目+合规替代方向（优先同校不提科目要求的专业）。
3. "物理+化学"表示两科都必须选考，不能写成二选一；"不提科目要求"仅指选科条件，不等于没有体检/单科要求。
4. 若学生选科已满足目标专业，不得建议放弃其中任何必选科目。
5. 本规则只对 ${scope.gradeLevel} 学段生效；若家长档案的学段或学科与本条规则不符，不得生搬硬套，须在 strategy_note 说明。
${violations.length ? `\n【本次必须修正的违规项】\n${violations.map((v) => `${v.school}·${v.major} 要求 ${v.required.join('+')}，学生缺少 ${v.missing.join('+')}`).join('\n')}` : ''}
`
}

/**
 * 代码级校验 + 确定性重写。
 * 返回 { violations, action, plan }，plan 为可能被重写后的 draft。
 */
export function enforcePolicy(plan, retrieval, profile, userId) {
  const violations = (retrieval?.rules || []).filter((r) => !r.eligible && !r.alternative)
  const allText = [
    plan?.title, plan?.roadmap_summary, plan?.strategy_note, plan?.target,
    ...((plan?.nodes || []).flatMap((n) => [n.title, n.description])),
  ].filter(Boolean).join(' ')

  if (!violations.length) {
    logValidation(userId, profile, retrieval, [], 'pass')
    return { violations: [], action: 'pass', plan }
  }

  const alreadyCompliant = allText.includes('【选科合规】')
  if (alreadyCompliant) {
    logValidation(userId, profile, retrieval, violations, 'rewritten')
    return { violations, action: 'rewritten', plan }
  }

  const scope = retrieval?.scope || resolveScope(profile || {})
  const place = scope.province === '全国' ? '全国通用政策' : `${scope.province}官方考试院`
  const v = violations[0]
  const alt = (retrieval?.rules || []).find((r) => r.alternative && r.school === v.school)
  const altText = alt ? `同校不提科目要求方向「${alt.major}」` : '同校不提科目要求的专业方向（以官方表为准）'
  const notice =
    `【选科合规】目标「${v.school} · ${v.major}」按${place}${scope.cohort}选科要求须选考 ${v.required.join('+')}，` +
    `当前选科缺少 ${v.missing.join('+')}，不具备报考资格；规划已改以 ${altText} 为可达目标，` +
    `如坚持原专业须在选科窗口内补选缺失科目。（政策来源：${v.source_url || place}）`

  const rewritten = {
    ...plan,
    roadmap_summary: `${notice} ${plan?.roadmap_summary || ''}`,
    nodes: [
      {
        node_type: 'phase',
        title: '第 0 阶段：选科合规校准（政策硬约束）',
        description: notice,
        days: 7,
        target: 1,
        current: 0,
        mode: 'self_study',
        delivery_mode: 'self_study',
        granularity: 'week',
        status: 'pending',
      },
      ...(plan?.nodes || []),
    ].slice(0, 8),
  }
  console.warn('[policy] 违规规划已拦截并重写', {
    province: scope.province, gradeLevel: scope.gradeLevel,
    school: v.school, major: v.major, required: v.required, missing: v.missing,
  })
  logValidation(userId, profile, retrieval, violations, 'rewritten')
  return { violations, action: 'rewritten', plan: rewritten }
}

export function logValidation(userId, profile, retrieval, violations, action) {
  const targets = targetList(profile)
  const scope = retrieval?.scope || resolveScope(profile || {})
  pool.query(
    `INSERT INTO policy_validation_log
      (user_id,school,major,selected_subjects,required_subjects,violations,action,province,grade_level,subject)
     VALUES($1,$2,$3,$4::text[],$5::text[],$6::jsonb,$7,$8,$9,$10)`,
    [userId || null, targets[0]?.school || null, targets[0]?.major || null,
      retrieval?.selected || [],
      [...new Set((retrieval?.rules || []).flatMap((r) => r.required || []))],
      JSON.stringify(violations), action, scope.province, scope.gradeLevel, scope.subject],
  ).catch((e) => console.warn('[policy] 校验日志写入失败', e.message))
}

export default { resolveScope, retrievePolicy, buildPolicyPrompt, enforcePolicy, logValidation }
