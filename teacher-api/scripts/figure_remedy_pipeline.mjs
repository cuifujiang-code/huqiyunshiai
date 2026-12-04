/**
 * 三层补图流水线（主动补救型多模态智能体核心）
 *
 *   ① 原生像素提取：题干指纹 → 已提取的 1:1 DOCX 图片 → Vision 质检
 *   ② GGB 智能重绘：无候选 / Vision REJECT → DeepSeek 提参数 → GGB 作图 → Vision 质检
 *   ③ 人工兜底：两级都失败 → need_manual_review
 *
 * 铁律：任何图片入库前必须通过 Vision 质检；不过检的图绝不入库。
 */
import pg from 'pg'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderTextbookFigure, closeGgb } from '../server/paperTools/ggbTextbookFigure.js'
import { checkFigureMatchesQuestion } from '../server/paperTools/figureVisionQA.js'
import { callDoubaoAI } from '../server/doubaoClient.js'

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

const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.slice(8)) || 20
const DRY = process.argv.includes('--dry')
const FIG_DIR = path.join(root, 'storage/exam-papers/figures')
const PUB = 'https://huqiyunshiai.online/storage/exam-papers/figures'

function normalize(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/\$[^$]*\$/g, '')
    .replace(/\\[a-zA-Z]+/g, '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').toLowerCase()
}

/** GGB 参数化 Prompt：让 DeepSeek 只输出图形 spec，不写坐标细节 */
const GGB_SYSTEM = `你是 K12 数学教材插图规格生成器。只输出一个 JSON 对象，不要 markdown、不要解释。

能套模板就必须套（不要自己编坐标）：
- "cube" 正方体 ABCD-A1B1C1D1 / "cuboid" 长方体 / "pyramid4" 四棱锥 P-ABCD
- "pyramid3" 三棱锥 P-ABC / "prism3" 三棱柱 ABC-A1B1C1 / "prism4" 四棱柱

套模板时只输出：
{"shape":"pyramid4","points":{"P":[1,1,2.4]},"extraPoints":{"E":{"edge":["P","C"],"t":0.5}},"extraSegments":[["D","E"],["B","D"]]}
- points 可覆盖模板顶点（如 PD⊥底面 → P 在 D 正上方 {"P":[0,2,2]}）
- extraPoints 用 edge+t 表达棱上的中点/三等分点
- extraSegments / extraDashed 是题目额外连线

非模板（平面几何/函数图）才用自由坐标：
{"mode":"plane","points":{"A":[0,0],"B":[4,0]},"segments":[["A","B"]],"dashed":[],"axes":false}
{"mode":"function","functions":[{"name":"f","expr":"x^3-3x","xmin":-2,"xmax":2}],"axes":true,"view":{"xmin":-3,"xmax":3,"ymin":-4,"ymax":4}}
{"mode":"plane","curves":[{"name":"c1","eq":"x^2/16+y^2/9=1"}],"axes":true}

铁律：
1. 题干有"如图/下图"就必须给得出图；纯代数题输出 {"skip":true}
2. 坐标必须是纯数字，禁止 sqrt/pi/分数
3. 同一条边不得同时出现在 segments 和 dashed`

function extractJson(text) {
  const s = String(text || '')
  const i = s.indexOf('{')
  if (i < 0) return null
  let d = 0, inStr = false, esc = false
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
    if (c === '"') inStr = true
    else if (c === '{') d++
    else if (c === '}') { d--; if (d === 0) return JSON.parse(s.slice(i, k + 1)) }
  }
  return null
}

async function main() {
  // 取样：优先四棱锥、含"如图"的 pure-text 题（原图丢失场景）
  const { rows: samples } = await pool.query(`
    SELECT id, content, subject, tags
    FROM teacher_question_bank_purged_fig
    WHERE purge_reason IN ('ref_no_img','has_img')
      AND content ~* '如图|下图'
      AND content ~* '四棱锥|三棱锥|棱柱|函数|椭圆|双曲线|抛物线|图象'
    ORDER BY (CASE WHEN content ~* '四棱锥' THEN 0 ELSE 1 END), random()
    LIMIT $1
  `, [LIMIT])
  console.log(`样本：${samples.length} 道`)

  // 已提取的 1:1 原生图索引（题干指纹 → 图路径）
  const extracted = fs.existsSync('/tmp/backfill.json')
    ? JSON.parse(fs.readFileSync('/tmp/backfill.json', 'utf8'))
    : []
  const index = extracted.map((e) => ({ fp: normalize(e.stem_full).slice(4, 22), files: e.files || [] }))

  const stat = {
    total: samples.length,
    native_pass: 0, native_reject: 0,
    ggb_pass: 0, ggb_reject: 0, ggb_error: 0,
    manual: 0, skip: 0,
    revived: 0,
  }
  const report = []

  for (const q of samples) {
    const stem = String(q.content || '').replace(/<[^>]+>/g, ' ').slice(0, 800)
    const norm = normalize(q.content)
    const fp = norm.slice(4, 22)
    let layer = ''
    let finalUrl = null
    let passed = false          // ← 独立标记，不依赖 DRY 模式下的 URL 赋值
    let reason = ''

    // ── 第一层：原生提取图 + Vision
    const hit = index.find((x) => x.fp && (fp.includes(x.fp.slice(0, 10)) || x.fp.includes(fp.slice(0, 10))))
    if (hit && hit.files.length) {
      const src = hit.files[0]
      if (fs.existsSync(src)) {
        const b64 = fs.readFileSync(src).toString('base64')
        const v = await checkFigureMatchesQuestion({ stem, imageBase64: b64 })
        if (v.verdict === 'PASS') {
          stat.native_pass++
          layer = 'native'
          passed = true
          reason = v.reason
          if (!DRY) {
            fs.mkdirSync(FIG_DIR, { recursive: true })
            const name = `remedy_${q.id.slice(0, 8)}${path.extname(src)}`
            fs.copyFileSync(src, path.join(FIG_DIR, name))
            finalUrl = `${PUB}/${name}`
          }
        } else {
          stat.native_reject++
          reason = `原生图 REJECT：${v.reason}`
        }
      }
    }

    // ── 第二层：GGB 重绘 + Vision
    if (!passed && !layer) {
      try {
        const raw = await callDoubaoAI(GGB_SYSTEM, `题目：${stem}`, { temperature: 0.1 })
        const spec = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
        if (!spec || spec.skip) {
          stat.skip++
          layer = 'skip'
          reason = 'AI 判定该题不需要图'
        } else {
          const fig = await renderTextbookFigure(spec)
          const b64 = fig.png.toString('base64')
          const v = await checkFigureMatchesQuestion({ stem, imageBase64: b64 })
          if (v.verdict === 'PASS') {
            stat.ggb_pass++
            layer = 'ggb'
            passed = true
            reason = v.reason
            if (!DRY) {
              fs.mkdirSync(FIG_DIR, { recursive: true })
              const name = `remedy_ggb_${q.id.slice(0, 8)}.png`
              fs.writeFileSync(path.join(FIG_DIR, name), fig.png)
              finalUrl = `${PUB}/${name}`
            }
          } else {
            stat.ggb_reject++
            reason = `GGB 图 REJECT：${v.reason}`
          }
        }
      } catch (e) {
        stat.ggb_error++
        reason = `GGB 异常：${String(e.message).slice(0, 60)}`
      }
    }

    // ── 第三层：人工兜底
    if (!passed && layer !== 'skip') {
      stat.manual++
      layer = 'manual'
    }
    if (passed) stat.revived++

    // 落库：PASS 的题恢复 + 挂图；其余只记录
    if (!DRY && passed && finalUrl) {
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
        SET content = regexp_replace(content, '<img\\b[^>]*>', '', 'gi') || $2, updated_at = now()
        WHERE id = $1
      `, [q.id, `<img src="${finalUrl}" class="question-figure" alt="题图" />`])
      await pool.query(`
        INSERT INTO question_figures (question_id, seq, type, source, status, confidence, issues, image_url)
        VALUES ($1,1,'geometry',$2,'approved',0.95,$3::jsonb,$4)
        ON CONFLICT (question_id, seq) WHERE status <> 'rejected'
        DO UPDATE SET status='approved', image_url=EXCLUDED.image_url, source=EXCLUDED.source, updated_at=now()
      `, [q.id, layer === 'native' ? 'docx_extract' : 'redraw', JSON.stringify([`layer:${layer}`, reason]), finalUrl])
    } else if (!DRY) {
      await pool.query(`
        INSERT INTO question_figures (question_id, seq, type, source, status, confidence, issues)
        VALUES ($1,1,'unknown','unknown','pending',0,$2::jsonb)
        ON CONFLICT (question_id, seq) WHERE status <> 'rejected'
        DO UPDATE SET status='pending', issues=EXCLUDED.issues, updated_at=now()
      `, [q.id, JSON.stringify(['need_manual_review', layer, reason])])
    }

    report.push({ id: q.id, qnum: null, layer, reason: reason.slice(0, 70), stem: stem.slice(0, 40) })
    console.log(`  [${layer || '?'}] ${q.id.slice(0, 8)} ${reason.slice(0, 46)}`)
  }

  console.log('\n=== 三层补图结果 ===')
  console.log(JSON.stringify(stat, null, 1))
  console.log(`复活率：${(stat.revived / Math.max(1, stat.total) * 100).toFixed(0)}%`)
  fs.writeFileSync('/tmp/remedy_report.json', JSON.stringify({ stat, report }, null, 1))
  await closeGgb()
  await pool.end()
}
main().catch(async (e) => { console.error(e); try { await closeGgb() } catch {} ; process.exit(1) })
