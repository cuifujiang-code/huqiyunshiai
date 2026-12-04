/**
 * 精准回填：把新管线提取的 1:1 原生图，挂回被清空的题目
 *
 * 流程：
 *   1. 读 Python 提取产物 /tmp/backfill.json（含 docx/qnum/stem_full/图路径）
 *   2. 题干归一化指纹（去 LaTeX、HTML、标点、空格）→ 在废弃表匹配
 *   3. 匹配成功 → 把题从 purged 表恢复到主表 + 写 question_figures(approved) + 正文插 img
 *   4. 匹配失败 → 跳过（绝不硬挂）
 */
import pg from 'pg'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
for (const f of ['.env', '.env.local']) {
  const p = path.join(root, f)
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
const JSON_FILE = process.argv.find((a) => a.startsWith('--file='))?.slice(7) || '/tmp/backfill.json'
const FIG_DIR = path.join(root, 'storage/exam-papers/figures')
const PUB = 'https://huqiyunshiai.online/storage/exam-papers/figures'

/** 归一化：去 LaTeX / HTML / 标点 / 空白，只留汉字与字母数字 */
function normalize(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\$[^$]*\$/g, '')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .toLowerCase()
}

async function main() {
  if (!fs.existsSync(JSON_FILE)) throw new Error(`缺文件 ${JSON_FILE}`)
  const items = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'))
  console.log(`候选带图题：${items.length}（${APPLY ? 'APPLY' : 'DRY-RUN'}）`)

  const stat = { matched: 0, restored: 0, figures: 0, noMatch: 0, reasons: {} }
  const done = []

  for (const it of items) {
    const norm = normalize(it.stem_full)
    if (norm.length < 12) { stat.noMatch++; stat.reasons.too_short = (stat.reasons.too_short || 0) + 1; continue }
    // 取中间一段 18 字做指纹（避开题号与首字噪声）
    const fp = norm.slice(4, 22) || norm.slice(0, 18)

    // 在废弃表按归一化内容匹配（用 SQL 侧同样归一化）
    const { rows } = await pool.query(`
      SELECT id, purge_reason, content
      FROM teacher_question_bank_purged_fig
      WHERE regexp_replace(
              regexp_replace(
                regexp_replace(content, '<[^>]+>', '', 'g'),
              '\\$[^$]*\\$', '', 'g'),
            '[^一-龥A-Za-z0-9]', '', 'g') ILIKE $1
      LIMIT 1
    `, [`%${fp}%`])

    if (!rows.length) {
      stat.noMatch++
      stat.reasons.no_match = (stat.reasons.no_match || 0) + 1
      continue
    }
    const q = rows[0]
    stat.matched++
    done.push({ qid: q.id, qnum: it.qnum, docx: it.docx, files: it.files, reason: q.purge_reason })

    if (APPLY) {
      // 复制图片到 figures 目录（1:1 字节）
      fs.mkdirSync(FIG_DIR, { recursive: true })
      const urls = []
      for (const src of it.files) {
        const ext = path.extname(src)
        const name = `native_${q.id.slice(0, 8)}_${path.basename(src, ext)}${ext}`
        const dst = path.join(FIG_DIR, name)
        if (!fs.existsSync(dst)) fs.copyFileSync(src, dst)
        urls.push(`${PUB}/${name}`)
      }
      const imgTags = urls.map((u) => `<img src="${u}" class="question-figure" alt="原卷配图" />`).join('')
      // 恢复题目（显式 31 列，剔除 purge_reason/purged_at）
      await pool.query(`
        INSERT INTO teacher_question_bank
        SELECT p.id, p.teacher_id, p.subject, p.grade, p.knowledge_point, p.question_type,
               p.difficulty, p.content, p.options, p.answer, p.analysis, p.source, p.tags,
               p.visibility, p.created_at, p.updated_at, p.knowledge_point_ids, p.ability_dimension,
               p.suitable_stage, p.estimated_time, p.textbook_version, p.search_text, p.topic_group,
               p.topic_tag, p.latex_blocks, p.source_type, p.content_md5, p.kp_code, p.kp_path,
               p.is_invalid, p.is_dirty
        FROM teacher_question_bank_purged_fig p WHERE p.id = $1
        ON CONFLICT (id) DO NOTHING
      `, [q.id])
      await pool.query(`
        UPDATE teacher_question_bank
        SET content = regexp_replace(content, '<img\\b[^>]*>', '', 'gi') || $2,
            updated_at = now()
        WHERE id = $1
      `, [q.id, imgTags])
      for (let i = 0; i < urls.length; i++) {
        await pool.query(`
          INSERT INTO question_figures
            (question_id, seq, type, source, status, confidence, issues, image_url, source_file)
          VALUES ($1,$2,'geometry','docx_extract','approved',0.98,'[]'::jsonb,$3,$4)
          ON CONFLICT (question_id, seq) WHERE status <> 'rejected'
          DO UPDATE SET status='approved', confidence=0.98, image_url=EXCLUDED.image_url,
                        source='docx_extract', updated_at=now()
        `, [q.id, i + 1, urls[i], it.docx])
      }
      stat.restored++
      stat.figures += urls.length
    }
  }

  console.log(JSON.stringify({ ...stat, sample: done.slice(0, 10) }, null, 1))
  if (APPLY) {
    const { rows } = await pool.query(`
      SELECT count(*) AS total, count(*) FILTER (WHERE content ~* '<img') AS with_img
      FROM teacher_question_bank
    `)
    console.log('题库现状', JSON.stringify(rows[0]))
  }
  await pool.end()
}
main().catch((e) => { console.error(e); process.exit(1) })
