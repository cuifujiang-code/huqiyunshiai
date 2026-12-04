/**
 * 题图质量审计：识别 GGB 自动生成的低质量图。
 *
 * 低质量特征（来自真机抽样）：
 *  - 默认 3D 坐标系：红 x 轴 / 绿 y 轴 / 蓝 z 轴 + 密集整数刻度点 + 轴端字母 x/y/z
 *  - 大面积空白、图形挤在中心小块
 *  - 背景残留淡灰公式水印
 *
 * 输出：按题目 id 列出可疑图及统计，供后续清理/重绘决策。
 * 用法：node scripts/audit_figure_quality.mjs [--write]
 */
import pg from 'pg'
import sharp from 'sharp'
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

const STORAGE = process.env.LOCAL_STORAGE_ROOT || path.join(root, 'storage')

async function analyze(file) {
  try {
    const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
    const w = info.width, h = info.height, ch = info.channels
    let red = 0, green = 0, blue = 0, nonWhite = 0
    // 抽样：每 2 像素取 1
    for (let i = 0; i < data.length; i += ch * 2) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (r < 255 || g < 255 || b < 255) nonWhite++
      // GGB 默认轴颜色近似：红 (255,0,0) / 绿 (0,128,0) / 蓝 (0,0,255)
      if (r > 150 && g < 90 && b < 90) red++
      else if (g > 90 && r < 90 && b < 90) green++
      else if (b > 150 && r < 90 && g < 90) blue++
    }
    const sampled = Math.ceil(data.length / (ch * 2))
    return {
      width: w, height: h,
      redRatio: +(red / sampled).toFixed(5),
      greenRatio: +(green / sampled).toFixed(5),
      blueRatio: +(blue / sampled).toFixed(5),
      inkRatio: +(nonWhite / sampled).toFixed(5),
    }
  } catch (e) {
    return { error: String(e.message) }
  }
}

async function main() {
  const { rows } = await pool.query(`
    SELECT id,
      (regexp_match(content, '<img[^>]+src=["'']?([^"'' >]+)', 'i'))[1] AS src,
      left(content, 100) AS stem
    FROM teacher_question_bank
    WHERE content ~* '/figures/ggb_'
  `)
  console.log(`含 GGB 图题目数：${rows.length}`)

  const buckets = { low3d: 0, possibleLow: 0, ok: 0, missing: 0, error: 0 }
  const lowList = []
  const possibleList = []
  for (const q of rows) {
    const filename = path.basename((q.src || '').split('?')[0])
    const file = path.join(STORAGE, 'exam-papers', 'figures', filename)
    if (!fs.existsSync(file)) { buckets.missing++; continue }
    const a = await analyze(file)
    if (a.error) { buckets.error++; continue }
    // 默认 3D 三色轴：红、绿、蓝三种颜色都显著存在（不管是否有灰色 3D 平面底纹）
    const has3dAxes = a.redRatio > 0.0006 && a.greenRatio > 0.0006 && a.blueRatio > 0.0006
    const sparse = a.inkRatio < 0.06  // 大量空白
    if (has3dAxes) {
      buckets.low3d++
      lowList.push({ id: q.id, ...a, stem: String(q.stem).replace(/\s+/g, ' ').slice(0, 70) })
    } else if (has3dAxes || sparse) {
      buckets.possibleLow++
      possibleList.push({ id: q.id, ...a, stem: String(q.stem).replace(/\s+/g, ' ').slice(0, 70) })
    } else {
      buckets.ok++
    }
  }
  console.log('分类统计：', JSON.stringify(buckets))
  console.log(`低质量 3D 坐标图样本（前 25）：`)
  lowList.slice(0, 25).forEach((r) => console.log(`  ${r.id} red=${r.redRatio} green=${r.greenRatio} blue=${r.blueRatio} ink=${r.inkRatio} ${r.stem}`))

  console.log(`疑似图样本（前 15）：`)
  possibleList.slice(0, 15).forEach((r) => console.log(`  ${r.id} red=${r.redRatio} green=${r.greenRatio} blue=${r.blueRatio} ink=${r.inkRatio} ${r.stem}`))

  if (process.argv.includes('--write')) {
    const outDir = '/tmp'
    fs.writeFileSync(path.join(outDir, 'ggb_low_quality_list.json'), JSON.stringify(lowList, null, 2))
    fs.writeFileSync(path.join(outDir, 'ggb_possible_list.json'), JSON.stringify(possibleList, null, 2))
    console.log(`已写入 /tmp/ggb_low_quality_list.json（${lowList.length} 条）与 /tmp/ggb_possible_list.json（${possibleList.length} 条）`)
  }
  await pool.end()
}
main().catch((e) => { console.error(e); process.exit(1) })
