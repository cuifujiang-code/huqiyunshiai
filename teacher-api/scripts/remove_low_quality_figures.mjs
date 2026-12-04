/**
 * 移除低质量 GGB 3D 坐标轴失败图（由 audit_figure_quality.mjs 生成清单）。
 *
 * 这些图是旧渲染管线的失败产物：默认红绿蓝 3D 轴 + 密集刻度点 + 图形挤在原点，
 * 且被挂到完全无关的题上（地理/物理/纯代数题）。属错误配图，直接移除比保留更好。
 *
 * 用法：
 *   node scripts/remove_low_quality_figures.mjs            # dry-run
 *   node scripts/remove_low_quality_figures.mjs --apply    # 实际写入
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
const LIST_FILE = process.argv.find((a) => a.startsWith('--list='))?.slice(7) || '/tmp/ggb_low_quality_list.json'
const list = JSON.parse(fs.readFileSync(LIST_FILE, 'utf8'))
const ids = list.map((x) => x.id)
console.log(`低质量图清单：${ids.length} 道题（来自 ${LIST_FILE}）`)

const GGB_IMG_RE = /<img\b[^>]*\/figures\/ggb_[^>]*>/gi

async function main() {
  // 分批查询，避免 SQL 参数过多
  const found = []
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200)
    const { rows } = await pool.query(
      `SELECT id, content FROM teacher_question_bank WHERE id = ANY($1::uuid[])`,
      [batch]
    )
    found.push(...rows)
  }
  console.log(`命中题目：${found.length}`)

  let questions = 0, images = 0
  const updates = []
  for (const q of found) {
    let removed = 0
    const newContent = String(q.content || '').replace(GGB_IMG_RE, () => { removed++; return '' })
    if (removed === 0) continue
    questions++; images += removed
    updates.push({ id: q.id, content: newContent, removed })
  }
  console.log(APPLY ? '=== APPLY ===' : '=== DRY RUN ===', JSON.stringify({ questions, images }))

  if (APPLY) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      for (const u of updates) {
        await client.query(
          `UPDATE teacher_question_bank SET content=$2, updated_at=now() WHERE id=$1`,
          [u.id, u.content]
        )
      }
      await client.query('COMMIT')
      console.log(`已更新 ${updates.length} 道题`)
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }
  await pool.end()
}
main().catch((e) => { console.error(e); process.exit(1) })
