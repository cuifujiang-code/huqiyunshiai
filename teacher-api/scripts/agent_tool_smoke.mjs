#!/usr/bin/env node
/**
 * Agent 31 Tool 连通性冒烟：直接走 toolRegistry.invokeTool（Router 的同一入口）。
 * 原则：写工具优先用非法 ID / 专用标记，避免污染真实业务数据；产生的测试行在末尾清理。
 * 用法（服务器）：cd /var/teacher-api && node scripts/agent_tool_smoke.mjs
 */
import dotenv from 'dotenv'
import pg from 'pg'
// 生产环境 DeepSeek 密钥在 .env，PDF/几何路径在 .env.local；必须在导入业务模块前同时加载
dotenv.config({ path: process.env.DOTENV_CONFIG_PATH || '.env' })
dotenv.config({ path: '.env.local', override: true })
const { createSession } = await import('../server/authLocal.js')
const { listTools, invokeTool } = await import('../server/agent/toolRegistry.js')

const TEACHER_ID = process.env.AGENT_TEST_TEACHER_ID || 'a0000000-0000-4000-8000-000000009999'
const ARTIFACT_DIR = process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent'
const ZERO = '00000000-0000-4000-8000-000000000000'
const pool = new pg.Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 3,
})

const { rows: [f] } = await pool.query(`
  SELECT
    (SELECT id::text FROM teacher_question_bank WHERE is_invalid=false AND is_dirty=false LIMIT 1) AS qid,
    (SELECT id::text FROM student_profiles WHERE teacher_id=$1 LIMIT 1) AS profile_id,
    (SELECT student_user_id::text FROM student_profiles WHERE teacher_id=$1 LIMIT 1) AS student_uid,
    (SELECT id::text FROM teacher_private_items WHERE teacher_id=$1 LIMIT 1) AS resource_id
`, [TEACHER_ID])

const ctx = {
  userId: TEACHER_ID,
  token: await createSession(TEACHER_ID),
  artifactDir: ARTIFACT_DIR,
  traceId: `smoke_${Date.now()}`,
  stepResults: {},
}

const FIXTURES = {
  Tool_SearchQuestions: { subject: '数学', grade_level: '高中', keyword: '函数', limit: 3 },
  Tool_GetFilterOptions: {},
  Tool_GetQuestionDetail: { question_id: f?.qid || ZERO },
  Tool_SearchPolicy: { province: '浙江', grade_level: '高中', subject: '数学' },
  Tool_ValidatePolicy: { plan: { title: '冒烟', nodes: [] }, profile: { province: '浙江' } },
  Tool_GetStudentDetail: { student_user_id: f?.student_uid || ZERO },
  Tool_GetNotifications: { limit: 5 },

  Tool_GenerateLayout: { subject: '数学', grade_level: '高中', template_type: 'handout', title: '工具冒烟讲义', content: '<h2>工具冒烟</h2><p>1+1=2</p>' },
  Tool_SaveDocument: { title: '冒烟', blocks_html: '<p>x</p>', document_id: ZERO },
  Tool_GenerateExam: { subject: '数学', grade_level: '高中', template_type: 'exam', question_ids: f?.qid ? [f.qid] : [ZERO] },
  Tool_DrawGeometry: { subject: '数学', grade_level: '高中', diagram_type: 'plane', description: '等腰三角形 ABC，AB=AC，底边 BC 水平', style: 'exam' },
  Tool_GenerateVariant: { subject: '数学', question_id: f?.qid || ZERO, count: 1 },
  Tool_ExplainQuestion: { subject: '数学', question_id: f?.qid || ZERO, audience: 'student' },
  Tool_GeneratePlan: { profile_id: ZERO },
  Tool_RegeneratePlan: { plan_id: ZERO, reason: '__tool_smoke__' },
  Tool_GenerateRemedy: { node_id: ZERO, weak_topics: ['函数'] },
  Tool_AnalyzePaper: { subject: '数学', answer_images: [], student_id: f?.student_uid || ZERO },
  Tool_GenerateTextbook: { subject: '数学', grade_level: '高中', chapter_list: ['集合'] },

  Tool_CreateAssignment: { title: '冒烟作业', question_ids: f?.qid ? [f.qid] : [ZERO], node_id: ZERO },
  Tool_UpdateNodeStatus: { node_id: ZERO, status: 'done' },
  Tool_ManageBinding: { action: 'bind', bind_code: 'INVALID_SMOKE_CODE', role: 'parent' },
  Tool_CreateNotification: { title: '工具冒烟', content: '31 Tool 连通性检查', dedupe_key: `tool_smoke_${ctx.traceId}` },
  Tool_MarkNotificationRead: { notification_ids: [ZERO] },
  Tool_SavePrivateQuestion: { content_html: '<p>__tool_smoke__</p>', subject: '数学', tags: ['__tool_smoke__'] },
  Tool_DistributeResource: { resource_id: ZERO, student_ids: [] },
  Tool_RecordCorrection: { action_type: 'question_fix', before_content: 'a', after_content: 'b', reason: '__tool_smoke__' },

  Tool_CallAI: { task_type: 'photo-search', label: 'tool-smoke', payload: { clientOcrText: '已知 x=1，求 x² 的值。' } },
  Tool_GetAICacheHealth: {},
  Tool_ExportFinetuneData: { days: 7 },

  Tool_GetStudentWeakness: { student_user_id: f?.student_uid || ZERO, limit: 3 },
  Tool_GeneratePaper: { subject: '数学', grade_level: '高中', template_type: 'exam', title: '工具冒烟试卷', content: '<p>已知 x=1，求 x²。</p>' },
}

const FATAL_CODES = new Set(['NOT_WIRED', 'UNKNOWN_TOOL', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_504', 'BAD_RESPONSE'])
const tools = listTools()
console.log(`[冒烟] Token 已生成；工具数 ${tools.length}；题库样本 ${f?.qid ? '已取到' : '缺失'}\n`)

let ok = 0, safeError = 0, failed = 0
const rows = []
for (const t of tools) {
  const args = FIXTURES[t.name]
  if (!args) {
    rows.push([t.name, 'FAIL', 0, '缺少冒烟参数'])
    failed++
    continue
  }
  const r = await invokeTool(t.name, args, ctx)
  let status
  if (r.success) { status = 'OK'; ok++ }
  else if (FATAL_CODES.has(r.error?.code)) { status = 'FAIL'; failed++ }
  else { status = 'SAFE_ERR'; safeError++ }
  const brief = r.success
    ? JSON.stringify(r.data || {}).slice(0, 90)
    : `${r.error?.code}: ${r.error?.message}`.slice(0, 90)
  rows.push([t.name, status, r.duration_ms, brief])
  console.log(`${status === 'OK' ? '✓' : status === 'SAFE_ERR' ? '·' : '✗'} ${t.name.padEnd(30)} ${String(r.duration_ms).padStart(6)}ms  ${brief}`)
}

// 清理测试写入的业务数据（纠错语料/私有题），不污染微调池与资源库
const cleaned = await pool.query("DELETE FROM user_corrections WHERE reason='__tool_smoke__'")
const cleanedRes = await pool.query("DELETE FROM teacher_private_items WHERE content_html LIKE '%__tool_smoke__%'")
await pool.end()

console.log('\n──────── 汇总 ────────')
console.log(`总数 ${tools.length}｜成功 ${ok}｜安全错误 ${safeError}｜失败 ${failed}`)
console.log(`已清理冒烟纠错语料 ${cleaned.rowCount} 条、私有题 ${cleanedRes.rowCount} 条`)
console.log(failed ? '[冒烟] ❌ 存在未接线/服务异常工具' : '[冒烟] ✅ 31 个 Tool 均可通过 Router 入口调用')
process.exit(failed ? 1 : 0)
