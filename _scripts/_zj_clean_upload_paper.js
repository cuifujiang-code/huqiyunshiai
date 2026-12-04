/**
 * 服务器端：纯净重生卷 → 试卷资源库（paper 表 + storage/exam-papers/）
 * 用法: node _zj_clean_upload_paper.js <list.json>
 *   list.json = ["/var/teacher-api/_tmp_clean/xxx.pdf", ...]  或
 *               [{pdfPath, title, grade, area, year, tags}, ...]
 *
 * 去重：sha256(file) → paper.tags 内 sha256:xxx 标记 + 文件名唯一，
 *       完全相同的干净卷重复上传时跳过。
 */
import pg from 'pg'
import { readFile, mkdir, writeFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'

const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
})
const TEACHER_ID = '00000000-0000-4000-8000-0003b143f19d'
const STORAGE_DIR = '/var/teacher-api/storage/exam-papers'
const JSON_DIR = '/var/teacher-api/storage/exam-papers/json'
const PUBLIC_PREFIX = '/storage/exam-papers/'
const sha256 = (b) => createHash('sha256').update(b).digest('hex')

const inputFile = process.argv[2]
if (!inputFile) { console.error('MISSING_INPUT'); process.exit(2) }
const raw = JSON.parse(await readFile(inputFile, 'utf8'))
const entries = (Array.isArray(raw) ? raw : []).map((x) =>
  typeof x === 'string' ? { pdfPath: x } : x,
)
if (!entries.length) { console.log('NO_ENTRIES'); process.exit(0) }

await mkdir(STORAGE_DIR, { recursive: true })
await mkdir(JSON_DIR, { recursive: true })
const client = await pool.connect()
let inserted = 0, skippedDup = 0, skippedMissing = 0, failed = 0, jsonStored = 0
try {
  await client.query('BEGIN')
  for (const e of entries) {
    const src = String(e.pdfPath || '')
    if (!src) { skippedMissing++; continue }
    let buf
    try { buf = await readFile(src) } catch { skippedMissing++; continue }
    if (buf.length < 1000) { skippedMissing++; continue }

    const hash = sha256(buf)
    // ★ 结构化骨架（questions JSON）与干净卷同批次落盘。
    //   即使 paper 记录已因哈希去重跳过，也要补存 JSON，供「按参数重生成」接口使用。
    if (e.jsonPath) {
      try {
        const jbuf = await readFile(e.jsonPath)
        if (jbuf.length > 10) {
          await writeFile(join(JSON_DIR, `clean_${hash.slice(0, 16)}.json`), jbuf)
          jsonStored++
        }
      } catch (err) {
        console.warn('JSON_STORE_SKIP', basename(String(e.jsonPath)), err?.message || err)
      }
    }
    const base = basename(src, '.pdf')
    // 元信息：优先显式传入，否则从文件名 年_地区_年级学期_考试类型_原名 解析
    const parts = base.split('_')
    const year = Number(e.year || parts[0]) || null
    const area = String(e.area || (parts[1] && parts[1] !== 'Unknown' ? parts[1] : '全国')).slice(0, 40)
    const gradeRaw = String(e.grade || parts[2] || '').replace(/Unknown/g, '')
    const grade = /高二/.test(gradeRaw) ? '高二' : (/高三/.test(gradeRaw) ? '高三' : '高一')
    const term = /下/.test(gradeRaw) ? '下学期' : (/上/.test(gradeRaw) ? '上学期' : '无')
    const examType = String(e.examType || parts[3] || '').replace(/Unknown/g, '')
    const title = String(e.title || base).slice(0, 160)
    const tags = [...new Set([
      'zj_clean_regen', '高中数学', `sha256:${hash.slice(0, 16)}`,
      ...(area && area !== '全国' ? [`地区:${area}`] : []),
      ...(examType ? [`类型:${examType}`] : []),
      ...(Array.isArray(e.tags) ? e.tags : []),
    ])]

    // 文件哈希去重
    const dup = await client.query(
      `SELECT id FROM paper WHERE tags ? $1 LIMIT 1`, [`sha256:${hash.slice(0, 16)}`],
    )
    if (dup.rowCount) { skippedDup++; continue }

    const fileName = `clean_${hash.slice(0, 16)}.pdf`
    const dest = join(STORAGE_DIR, fileName)
    await writeFile(dest, buf)
    const fileUrl = PUBLIC_PREFIX + fileName

    const searchText = `${title} ${subjectText()} ${grade} ${area} ${year || ''} ${tags.join(' ')}`.slice(0, 2000)
    await client.query(
      `INSERT INTO paper (title, subject, grade, term, exam_year, area, level,
        has_answer, has_analysis, file_url, file_type, file_size, page_count,
        set_type, view_count, download_count, upload_user_id, visibility, tags, search_text)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        title, '数学', grade, term, year, area, '精品',
        false, false, fileUrl, 'pdf', buf.length, 0,
        'single', 0, 0, TEACHER_ID, 'public', JSON.stringify(tags), searchText,
      ],
    )
    inserted++
  }
  await client.query('COMMIT')
} catch (e) {
  await client.query('ROLLBACK')
  console.error('UPLOAD_ERROR', e && e.message)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
function subjectText() { return '数学 高中数学 试卷' }
console.log('UPLOAD_DONE', JSON.stringify({ total: entries.length, inserted, skippedDup, skippedMissing, failed, jsonStored }))
