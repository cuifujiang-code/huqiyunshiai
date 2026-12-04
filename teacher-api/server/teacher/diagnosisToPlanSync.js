/**
 * 学生诊断 → 学生档案 → 家长端红灯
 *
 * 由 analyzePapers 完成后异步调用（不阻塞学生看报告）。
 * 薄弱点判定：单个知识点得分率 < 50% 即视为薄弱。
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 4,
})

const WEAK_RATIO = 0.5

function aggregateWeakTopics(results) {
  const map = new Map()
  for (const r of results || []) {
    for (const row of r?.rows || []) {
      const kp = String(row.knowledgePoint || row.kp || row.examPoint || '').trim()
      const full = Number(row.fullScore ?? row.scoreFull ?? row.full ?? 0)
      const got = Number(row.score ?? row.got ?? 0)
      if (!kp || !full || full <= 0) continue
      const cur = map.get(kp) || { got: 0, full: 0 }
      cur.got += got
      cur.full += full
      map.set(kp, cur)
    }
  }
  const weak = []
  for (const [kp, v] of map.entries()) {
    const ratio = v.full > 0 ? v.got / v.full : 1
    if (ratio < WEAK_RATIO) weak.push({ kp, ratio: Math.round(ratio * 100) / 100 })
  }
  weak.sort((a, b) => a.ratio - b.ratio)
  return weak.slice(0, 6)
}

/**
 * userId 是学生账号 id（auth_accounts.id）。
 * 学生档案通过 student_profiles.student_user_id 关联。
 */
export async function syncDiagnosisToPlan({ userId, results }) {
  if (!userId) return { skipped: 'no-user' }
  const weak = aggregateWeakTopics(results)
  if (!weak.length) return { skipped: 'no-weak-topic' }

  const p = await pool.query(
    `SELECT * FROM student_profiles WHERE student_user_id = $1 LIMIT 1`,
    [userId],
  )
  const profile = p.rows[0]
  if (!profile) {
    console.warn('[diagSync] 该学生未关联档案，跳过红灯同步:', userId)
    return { skipped: 'no-profile' }
  }

  // 1) 更新档案薄弱点
  const baseline = profile.academic_baseline || {}
  const merged = Array.from(new Set([...(baseline.weak_topics || []), ...weak.map((w) => w.kp)])).slice(0, 12)
  await pool.query(
    `UPDATE student_profiles SET academic_baseline = $2::jsonb WHERE id = $1`,
    [profile.id, JSON.stringify({
      ...baseline,
      weak_topics: merged,
      last_diagnosis_at: new Date().toISOString(),
      last_diagnosis_weak: weak,
    })],
  )

  // 2) 没有活跃规划 → 基于本次诊断自动生成 30 天初始规划（补全飞轮缺失环）
  let plan = await pool.query(
    `SELECT id FROM study_plans WHERE student_id = $1 AND status = 'active' LIMIT 1`,
    [profile.id],
  )
  let autoCreated = false
  if (!plan.rows.length) {
    try {
      const created = await createInitialPlan(profile, weak)
      if (created) {
        autoCreated = true
        plan = { rows: [{ id: created.id }] }
        console.log('[diagSync] 已自动生成初始规划', { student: profile.name, planId: created.id })
      }
    } catch (e) {
      console.warn('[diagSync] 自动生成规划失败', e?.message || e)
    }
  }
  if (!plan.rows.length) return { weak, profile_id: profile.id, red: 0, autoCreated: false }

  const planId = plan.rows[0].id
  const nodes = await pool.query(`SELECT id, title, status FROM plan_nodes WHERE plan_id = $1`, [planId])
  let red = 0
  for (const n of nodes.rows) {
    const hit = weak.find((w) => String(n.title).includes(w.kp) || w.kp.includes(String(n.title).slice(0, 4)))
    if (!hit) continue
    await pool.query(
      `UPDATE plan_nodes
       SET status = 'at_risk', risk_level = 'red',
           risk_reason = $2, triggered_at = now()
       WHERE id = $1 AND status <> 'achieved'`,
      [n.id, `诊断命中「${hit.kp}」，得分率 ${Math.round(hit.ratio * 100)}%`],
    )
    red += 1
  }

  // 红灯 → 家长端铃铛（异步通知，失败不影响诊断报告返回）
  if (red > 0) {
    try {
      const n = await import('./notificationStore.js')
      const parents = await n.resolveParentUserIds(profile.id)
      const kpText = weak.slice(0, 3).map((w) => w.kp).join('、')
      const refId = `${profile.id}:${new Date().toISOString().slice(0, 13)}`
      for (const parentId of parents) {
        await n.createNotification({
          userId: parentId, type: 'risk_alert',
          title: `${profile.name || '孩子'}的诊断触发 ${red} 个红灯`,
          content: `本次诊断薄弱点：${kpText}。学涯路线图已标红，建议查看并申请补救微卷。`,
          link: '/parent/roadmap', actorId: userId,
          refType: 'diagnosis_risk', refId,
        })
      }
      if (parents.length) console.log('[diagSync] 家长红灯通知已投递', parents.length)
    } catch (e) {
      console.warn('[diagSync] 家长红灯通知失败', e?.message || e)
    }
  }

  console.log('[diagSync] 完成', { student: profile.name, weak: weak.map((w) => w.kp), red, autoCreated })
  return { weak, profile_id: profile.id, plan_id: planId, red, autoCreated }
}


/**
 * 基于诊断薄弱点生成 30 天初始规划。
 * 复用 generatePlan 的 AI 能力，但把时间轴压缩到 30 天、只保留前 3 个阶段，
 * 保证新学生诊断完美立刻有一份「可执行、可亮灯」的短期规划。
 */
async function createInitialPlan(profile, weak) {
  const { generatePlan } = await import('./studyPlanGenerator.js')
  const store = await import('./studyPlanStore.js')

  const draft = await generatePlan(profile)
  const today = new Date()
  const iso = (d) => d.toISOString().slice(0, 10)
  const addDays = (base, n) => {
    const d = new Date(base.getTime())
    d.setUTCDate(d.getUTCDate() + n)
    return d
  }

  // 30 天三等分，保证每段都有明确达标线
  const stageDays = 10
  const srcNodes = Array.isArray(draft.nodes) ? draft.nodes : []
  const nodes = []
  // 标题必须带知识点，否则后续「匹配节点置红」会全部落空
  const kp0 = weak[0]?.kp || '薄弱点'
  const kp1 = weak[1]?.kp || kp0
  const labels = [
    `诊断补基础（0-10 天）· ${kp0}`,
    `专项突破（11-20 天）· ${kp1}`,
    `达标检测（21-30 天）· ${weak.map((w) => w.kp).slice(0, 2).join('、')}`,
  ]
  for (let i = 0; i < 3; i += 1) {
    const src = srcNodes[i] || {}
    const start = addDays(today, i * stageDays)
    const end = addDays(today, (i + 1) * stageDays - 1)
    nodes.push({
      node_type: i === 2 ? 'checkpoint' : 'phase',
      title: labels[i].slice(0, 60),  // 只用「阶段 + 知识点」，不拼 AI 的旧标题（会冗长重复）
      description: src.description || `针对 ${weak.map((w) => w.kp).slice(0, 3).join('、')} 进行专项训练。`,
      period_start: iso(start),
      period_end: iso(end),
      granularity: 'week',
      metric: {
        name: '达标率',
        target: [0.6, 0.75, 0.85][i],
        current: [Math.max(0.1, 1 - (weak[0]?.ratio ?? 0.5)), 0.5, 0.65][i],
        unit: 'ratio',
      },
      delivery_mode: src.delivery_mode || 'self_study',
      sort_order: i,
    })
  }

  const saved = await store.createPlanWithNodes(profile.teacher_id || null, {
    student_id: profile.id,
    plan_type: 'score',
    title: `${profile.grade}${weak[0]?.kp || ''} 30 天专项提升`,
    target: {
      metric: '薄弱点得分率',
      from: Math.round((1 - (weak[0]?.ratio ?? 0.5)) * 100),
      to: 85,
      deadline: iso(addDays(today, 30)),
      milestones: [{ at: iso(addDays(today, 10)).slice(0, 7), value: 65 }],
    },
    constraints: {
      budget_monthly: profile.family_context?.budget_monthly || 0,
      anxiety_level: profile.subjective_state?.anxiety_level || 3,
    },
    roadmap_summary: `本次诊断发现 ${weak.map((w) => w.kp).slice(0, 3).join('、')} 较弱，先用 30 天做一轮集中补强：前 10 天回基础，中间 10 天专项突破，最后 10 天检测验收。`,
    strategy_note: '短期规划优先解决最薄弱的一两个点，不求全面铺开。',
    generated_by: 'ai',
    ai_model: 'auto-diagnosis',
    nodes,
  })
  return saved?.plan || null
}
