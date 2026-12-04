/**
 * 题库错配图清洗：移除扫描件整页截图（sb_*.jpeg）作为题图的污染。
 *
 * 背景：拆题流水线把试卷整页扫描切片（sb_*.jpeg，含整页题目/答案/页码/水印）
 * 错误当作题图挂到题目上，导致「集合交集题配整页答案页」等严重错配。
 * 抽样验证 3/3 均为整页扫描件，决定全量移除。
 *
 * 用法：
 *   node scripts/clean_mismatched_figures.mjs          # dry-run
 *   node scripts/clean_mismatched_figures.mjs --apply  # 实际写入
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

const APPLY = process.argv.includes('--apply')
const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

// 匹配任何带 sb_ 文件名（扫描件整页切片）的 img 标签；兼容属性顺序/单双引号/自闭合
const SB_IMG_RE = /<img\b[^>]*\bsb_[0-9a-f]+_[0-9a-f]+\.(?:jpe?g|png|webp)[^>]*>/gi

function stripSbImages(text) {
  if (typeof text !== 'string' || !/sb_/i.test(text)) return { changed: false, text, removed: 0 }
  let removed = 0
  const out = text.replace(SB_IMG_RE, () => { removed++; return '' })
  return { changed: removed > 0, text: out, removed }
}

async function main() {
  const { rows } = await pool.query(`
    SELECT id, content, options, analysis
    FROM teacher_question_bank
    WHERE content ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
       OR options::text ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
       OR analysis ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
  `)
  console.log(`扫描件错配图题目数：${rows.length}`)

  let stat = { questions: 0, images: 0, contentChanged: 0, optionsChanged: 0, analysisChanged: 0 }
  const updates = []

  for (const q of rows) {
    const c = stripSbImages(q.content)
    let o = { changed: false, text: q.options, removed: 0 }
    if (typeof q.options === 'string') {
      o = stripSbImages(q.options)
    } else if (Array.isArray(q.options)) {
      const newArr = q.options.map((v) => stripSbImages(typeof v === 'string' ? v : String(v ?? '')))
      o = {
        changed: newArr.some((r) => r.changed),
        text: newArr.map((r) => r.text),
        removed: newArr.reduce((s, r) => s + r.removed, 0),
      }
    } else if (q.options && typeof q.options === 'object') {
      const json = JSON.stringify(q.options)
      const r = stripSbImages(json)
      o = { ...r, text: r.changed ? JSON.parse(r.text) : q.options }
    }
    const a = stripSbImages(q.analysis)

    const removed = c.removed + o.removed + a.removed
    if (removed === 0) continue

    stat.questions++
    stat.images += removed
    if (c.changed) stat.contentChanged++
    if (o.changed) stat.optionsChanged++
    if (a.changed) stat.analysisChanged++

    updates.push({
      id: q.id,
      content: c.text,
      options: typeof o.text === 'string' && q.options && typeof q.options === 'object' && !Array.isArray(q.options)
        ? JSON.parse(o.text)
        : o.text,
      analysis: a.text,
    })

    if (!APPLY && stat.questions <= 5) {
      console.log(`  [sample] ${q.id}: removed=${removed}`)
      console.log(`    before: ${String(q.content).slice(0, 160).replace(/\s+/g, ' ')}`)
      console.log(`    after : ${c.text.slice(0, 160).replace(/\s+/g, ' ')}`)
    }
  }

  console.log(APPLY ? '=== APPLY ===' : '=== DRY RUN ===', JSON.stringify(stat))

  if (APPLY) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      for (const u of updates) {
        await client.query(
          `UPDATE teacher_question_bank SET content=$2, options=$3::jsonb, analysis=$4, updated_at=now() WHERE id=$1`,
          [u.id, u.content, JSON.stringify(u.options ?? []), u.analysis]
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

  // 复查残留
  const { rows: left } = await pool.query(`
    SELECT count(*)::int AS n FROM teacher_question_bank
    WHERE content ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
       OR options::text ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
       OR analysis ~* 'sb_[0-9a-f]+_[0-9a-f]+\\.(jpe?g|png|webp)'
  `)
  console.log(`残留扫描件图题目数：${left[0].n}`)
  await pool.end()
}

main().catch((e) => { console.error(e); process.exit(1) })
