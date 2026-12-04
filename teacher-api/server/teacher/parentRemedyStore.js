/**
 * 家长端补救方案 + 微卷生成
 *
 * 流程：红灯节点 → 取薄弱知识点 → 题库检索 → 拼微卷 HTML → 生成 PDF → 返回方案与题目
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

/**
 * 推断要练的知识点。
 * 关键：必须用干净的知识点词（题库里是 kp_path / knowledge_point 的短词），
 * 不能把节点标题整句拼进去，否则 ILIKE 一条都匹配不到。
 */
function inferTopics(node, profile) {
  const weak = (profile?.academic_baseline?.weak_topics || [])
    .map((w) => String(w || '').trim())
    .filter((w) => w.length >= 2 && w.length <= 12)
  if (weak.length) return weak.slice(0, 2)

  // 兜底：从节点标题里剥掉修饰词，只留核心名词
  const core = String(node?.title || '')
    .replace(/第[一二三四五]阶段|阶段|补全|训练|突破|基础|专项|冲刺|检测|练习|提升|达标|综合|应试|适应/g, '')
    .trim()
    .slice(0, 10)
  return core ? [core] : []
}

export async function buildRemedy({ nodeId, parentUserId }) {
  // 1) 取节点，并校验该节点属于已绑定的学生
  const q = await pool.query(
    `SELECT n.*, s.student_id, p.name, p.academic_baseline
     FROM plan_nodes n
     JOIN study_plans s ON s.id = n.plan_id
     JOIN student_profiles p ON p.id = s.student_id
     JOIN parent_student_bindings b
       ON b.student_profile_id = p.id AND b.parent_user_id = $2 AND b.bind_status = 'active'
     WHERE n.id = $1`,
    [nodeId, parentUserId],
  )
  const node = q.rows[0]
  if (!node) {
    const err = new Error('节点不存在或无权访问')
    err.code = 'FORBIDDEN'
    throw err
  }

  const topics = inferTopics(node, { academic_baseline: node.academic_baseline })

  // 2) 检索题目：长尾知识点（如「立体几何中的线面角」）题库里常常匹配不到，
  //    必须逐级降级，否则家长点开看到「0 题」会直接失去信任。
  let questions = []
  const { searchQuestionsDeep } = await import('./questionFilterStore.js')
  const trySearch = async (kps, kw) => {
    try {
      const r = await searchQuestionsDeep({
        teacherId: parentUserId, knowledgePoints: kps, limit: 6, keyword: kw || '',
      })
      return (r.questions || r.items || []).slice(0, 6)
    } catch (e) {
      console.warn('[remedy] 检索失败', e?.message || e)
      return []
    }
  }

  // 第一轮：精确知识点
  questions = await trySearch(topics, topics[0] || '')
  // 第二轮：截短到 4 个字（「立体几何中的线面角」→「立体几何」）
  if (!questions.length && topics.length) {
    const broad = Array.from(new Set(topics.map((t) => t.slice(0, 4)).filter(Boolean)))
    questions = await trySearch(broad, broad[0])
  }
  // 第三轮：学科大类兜底
  if (!questions.length) {
    questions = await trySearch(['立体几何', '函数'], '立体几何')
  }

  // 3) 拼微卷 HTML
  const esc = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const toMath = (html) => String(html || '')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, l) => `<span data-math="${esc(l.trim())}" data-math-block="1"></span>`)
    .replace(/\$([^$\n]+?)\$/g, (_m, l) => `<span data-math="${esc(l.trim())}" data-math-block="0"></span>`)

  const items = questions.map((q, i) => {
    const stem = toMath(q.content || '')
    let html = `<p><strong>${i + 1}.</strong> ${stem}</p>`
    const opts = q.options
    if (Array.isArray(opts) && opts.length) {
      const parts = opts.map((o, k) => {
        const label = (o && o.label) || String.fromCharCode(65 + k)
        const text = typeof o === 'string' ? o : (o?.content || o?.text || '')
        return `${label}. ${toMath(text)}`
      })
      html += `<p>${parts.join('　　')}</p>`
    }
    return html
  }).join('')

  const bodyHtml = `
    <h1>微卷 · ${esc(node.title)}</h1>
    <p>针对薄弱点：${topics.map(esc).join('、') || '本节内容'}　｜　共 ${questions.length} 题　｜　建议 30 分钟内完成</p>
    <h2>一、专项训练</h2>
    ${items || '<p>暂未检索到匹配题目，请老师手动补充。</p>'}
  `

  // 4) 生成 PDF（失败不阻断，返回 null）
  let pdfBase64 = null
  try {
    const { generateHandoutPdf } = await import('../paperTools/handoutStudioPdf.js')
    const buf = await generateHandoutPdf({
      html: bodyHtml,
      title: `微卷-${node.title}`,
      template: 'exam',
      pageNumbers: true,
    })
    pdfBase64 = buf.toString('base64')
  } catch (e) {
    console.warn('[remedy] PDF 生成失败', e?.message || e)
  }

  // 5) AI 补救建议（失败给模板文案）
  let advice = ''
  try {
    const { callDoubaoAI } = await import('../doubaoClient.js')
    advice = await callDoubaoAI(
      '你是高中数学老师，给家长写 3 条具体可执行的补救建议，每条不超过 40 字，不要客套话。',
      `学生错点：${topics.join('、')}；节点目标：${node.title}；节点指标：${JSON.stringify(node.metric || {})}`,
      { label: 'Remedy', maxTokens: 400, temperature: 0.4, timeoutMs: 40000 },
    )
  } catch {
    advice = `1. 先重做《${node.title}》对应的课本例题，确保每一步都能说清理由。\n2. 每天限时 20 分钟做 5 道同类题，错题当天标注错因。\n3. 三天后回看错题本，仍错的题单独找老师面批。`
  }

  return {
    node: { id: node.id, title: node.title, metric: node.metric, status: node.status },
    topics,
    questionCount: questions.length,
    questions: questions.map((q) => ({ id: q.id, content: q.content, difficulty: q.difficulty })),
    advice,
    pdfBase64,
    pdfName: `微卷-${node.title}.pdf`,
  }
}

/** 从节点反查归属学生与老师（不信任前端传的 student_id / teacher_id） */
export async function resolveNodeOwner(nodeId, parentUserId) {
  const q = await pool.query(
    `SELECT s.student_id, p.teacher_id, p.name
     FROM plan_nodes n
     JOIN study_plans s ON s.id = n.plan_id
     JOIN student_profiles p ON p.id = s.student_id
     JOIN parent_student_bindings b
       ON b.student_profile_id = p.id AND b.parent_user_id = $2 AND b.bind_status = 'active'
     WHERE n.id = $1`,
    [nodeId, parentUserId],
  )
  return q.rows[0] || null
}

/** 模拟一次诊断命中：把节点置红（真实场景由学生端诊断事件调用） */
export async function markNodeAtRisk({ nodeId, parentUserId, reason }) {
  const q = await pool.query(
    `UPDATE plan_nodes n
     SET status = 'at_risk', risk_level = 'red', risk_reason = $3, triggered_at = now()
     FROM study_plans s
     JOIN student_profiles p ON p.id = s.student_id
     JOIN parent_student_bindings b
       ON b.student_profile_id = p.id AND b.parent_user_id = $2 AND b.bind_status = 'active'
     WHERE n.id = $1 AND n.plan_id = s.id
     RETURNING n.*`,
    [nodeId, parentUserId, reason || '诊断命中薄弱点'],
  )
  return q.rows[0] || null
}
