/**
 * 图形质量门禁 + 告警分级
 *
 * 扫描题库，把每一道题的图形资产写入 question_figures，并按三级告警归类：
 *   red    依赖图形但无任何可用图            → 必须补图
 *   yellow 有图但未审核/低置信               → 进人工工作台复核
 *   none   已审核通过                        → 组卷可用
 *
 * 用法：
 *   node scripts/figure_quality_gate.mjs             # 只统计
 *   node scripts/figure_quality_gate.mjs --apply     # 写入 question_figures
 */
import pg from 'pg'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
for (const envFile of ['.env', '.env.local']) {
  const p = path.join(root, envFile)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*?)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}
const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})
const APPLY = process.argv.includes('--apply')

const IMG_RE = /<img\b[^>]*src=["']?([^"' >]+)[^>]*>/gi

/** 从题干/选项/解析里抽出所有图片 URL */
function extractImages(q) {
  const out = []
  const push = (text) => {
    if (!text) return
    IMG_RE.lastIndex = 0
    let m
    while ((m = IMG_RE.exec(String(text))) !== null) out.push(m[1])
  }
  push(q.content)
  if (Array.isArray(q.options)) q.options.forEach(push)
  else if (typeof q.options === 'string') push(q.options)
  push(q.analysis)
  return out
}

/** 依据图片 URL 特征判定类型与置信度 */
function classify(url) {
  const u = String(url || '')
  if (u.startsWith('data:image')) {
    return { type: 'chart', source: 'pdf_extract', confidence: 0.62, issues: ['内嵌图未做版面校验'] }
  }
  if (/\/ggb_textbook_/.test(u)) {
    return { type: 'geometry', source: 'redraw', confidence: 0.92, issues: [] }
  }
  if (/\/figures\/ggb_/.test(u)) {
    return { type: 'geometry', source: 'docx_extract', confidence: 0.55, issues: ['历史 GGB 图，未按教材模板重绘'] }
  }
  if (/\.(svg)$/i.test(u)) {
    return { type: 'geometry', source: 'redraw', confidence: 0.9, issues: [] }
  }
  return { type: 'unknown', source: 'unknown', confidence: 0.3, issues: ['来源未知'] }
}

async function main() {
  const { rows: withImg } = await pool.query(`
    SELECT id, content, options, analysis
    FROM teacher_question_bank
    WHERE is_invalid IS NOT TRUE
      AND (content ~* '<img' OR options::text ~* '<img' OR analysis ~* '<img')
  `)
  const { rows: missing } = await pool.query(`
    SELECT id
    FROM teacher_question_bank
    WHERE is_invalid IS NOT TRUE
      AND question_needs_figure(content)
      AND content !~* '<img'
      AND options::text !~* '<img'
  `)

  const stat = { withImg: withImg.length, figures: 0, missing: missing.length, byType: {}, byStatus: {}, byAlarm: { red: 0, yellow: 0, none: 0 } }
  const records = []

  for (const q of withImg) {
    const urls = extractImages(q)
    if (!urls.length) continue
    urls.forEach((url, i) => {
      const c = classify(url)
      // 置信度 >=0.9 视为自动通过；其余待复核
      const status = c.confidence >= 0.9 ? 'approved' : 'pending'
      stat.figures++
      stat.byType[c.type] = (stat.byType[c.type] || 0) + 1
      stat.byStatus[status] = (stat.byStatus[status] || 0) + 1
      records.push({ qid: q.id, seq: i + 1, ...c, status, url })
    })
  }
  for (const q of missing) {
    stat.byStatus.missing = (stat.byStatus.missing || 0) + 1
    records.push({
      qid: q.id, seq: 1, type: 'unknown', source: 'unknown', confidence: 0,
      status: 'missing', url: null, issues: ['依赖图形但无任何图资产'],
    })
  }

  // 题目维度告警：有 approved → none；有 pending → yellow；只 missing → red
  const perQ = new Map()
  for (const r of records) {
    const cur = perQ.get(r.qid) || { approved: 0, pending: 0, missing: 0 }
    cur[r.status] = (cur[r.status] || 0) + 1
    perQ.set(r.qid, cur)
  }
  for (const v of perQ.values()) {
    if (v.approved > 0) stat.byAlarm.none++
    else if (v.pending > 0) stat.byAlarm.yellow++
    else stat.byAlarm.red++
  }

  console.log('=== 图形质量门禁 ===')
  console.log(JSON.stringify(stat, null, 1))

  if (APPLY) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      let n = 0
      for (const r of records) {
        await client.query(
          `INSERT INTO question_figures
             (question_id, seq, type, source, status, confidence, issues, image_url)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
           ON CONFLICT (question_id, seq) WHERE status <> 'rejected'
           DO UPDATE SET type=EXCLUDED.type, source=EXCLUDED.source,
             status=EXCLUDED.status, confidence=EXCLUDED.confidence,
             issues=EXCLUDED.issues, image_url=EXCLUDED.image_url, updated_at=now()`,
          [r.qid, r.seq, r.type, r.source, r.status, r.confidence, JSON.stringify(r.issues || []), r.url]
        )
        n++
      }
      await client.query('COMMIT')
      console.log(`已写入 question_figures：${n} 条`)
    } catch (e) {
      await client.query('ROLLBACK'); throw e
    } finally { client.release() }
  }
  await pool.end()
}
main().catch((e) => { console.error(e); process.exit(1) })
