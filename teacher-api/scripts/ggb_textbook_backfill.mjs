/**
 * GGB 教材规范图批量重绘
 *
 * 流程：题干 → AI 输出图形 spec(JSON) → ggbTextbookFigure 规范渲染 → 落盘/回填。
 * 与旧 ggb_backfill.mjs 的本质区别：不再让 AI 直接写 GGB 命令、不再用 3D 视图；
 * AI 只负责几何拓扑（点/边/遮挡关系），坐标投影、样式、视图全部由代码确定性控制。
 *
 * 用法：
 *   node scripts/ggb_textbook_backfill.mjs --limit 5            # 只出图到 /tmp，不改库
 *   node scripts/ggb_textbook_backfill.mjs --limit 5 --apply    # 落盘并回填题库
 */
import pg from 'pg'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { callDoubaoAI } from '../server/doubaoClient.js'
import { renderTextbookFigure, closeGgb, SHAPE_TEMPLATES } from '../server/paperTools/ggbTextbookFigure.js'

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
const limitArg = process.argv.find((a) => a.startsWith('--limit='))
const LIMIT = Number(limitArg?.split('=')[1] || 5)
const FIG_DIR = path.join(root, 'storage', 'exam-papers', 'figures')
const PUB_BASE = 'https://huqiyunshiai.online/storage/exam-papers/figures'

const SYSTEM = `你是 K12 数学教材插图规格生成器。只输出一个 JSON 对象，不要 markdown、不要解释。

【最高优先级】能套标准模板就必须套，绝不要自己编造立体几何顶点坐标。

可用模板（shape 字段）：
- "cube"      正方体 ABCD-A1B1C1D1
- "cuboid"    长方体 ABCD-A1B1C1D1
- "pyramid4"  四棱锥 P-ABCD
- "pyramid3"  三棱锥 P-ABC
- "prism3"    三棱柱 ABC-A1B1C1
- "prism4"    四棱柱 ABCD-A1B1C1D1

套模板时只输出：
{"shape":"cube","extraPoints":{"E":{"edge":["A1","B1"],"t":0.5},"F":{"edge":["B1","C1"],"t":0.5}},"extraSegments":[["E","F"],["E","C1"]]}
- extraPoints 表示棱上的点：edge 是哪条棱，t 是比例（0 在起点，1 在终点）
- extraSegments / extraDashed 是题目额外要求的连线（如截面、对角线）
- 不要写 points / segments / dashed（模板已包含标准骨架）

非模板情况（平面几何 / 函数图 / 模板完全不符的立体图）才用自由坐标：
1. mode："plane" 平面几何（[x,y]）；"function" 函数图像
2. points：顶点名 → [x,y]，必须纯数字（保留 3 位小数），禁止 sqrt/pi/分数
3. segments 可见边 / dashed 被遮挡的边，同一条边不得重复
4. functions：显函数 [{"name":"f","expr":"x^3-3x","xmin":-2,"xmax":2}]，^ 表示乘方
4b. curves：圆锥曲线用隐式方程（椭圆/双曲线/抛物线），[{"name":"c1","eq":"x^2/16+y^2/9=1"}]。
    ⚠ 椭圆/双曲线/抛物线题必须用 curves，绝不能硬套成 y=f(x) 显函数（会画成错误曲线）。
5. lines：过两点的整条直线（切线、渐近线等），[{"through":["Q","R"]}]
6. axes：函数图/圆锥曲线必须 true（画坐标轴）；平面几何 false
7. captions：特殊标注 {"P":"P(x_n,f(x_n))"}
8. view：圆锥曲线建议显式给出 {"xmin":-6,"xmax":6,"ymin":-5,"ymax":5}，保证曲线完整
9. hideLabels：辅助点 ["R"]

判断要点：
- 题目出现「正方体/长方体/棱柱/棱锥/三棱锥/四棱锥」优先套对应模板；
- 题中提到的中点、三等分点用 extraPoints 的 edge+t 表达，不要给坐标；
- 函数图象题用 function 模式，xmin/xmax 要让曲线主体在视图内；
- 纯代数题不需要图就输出 {"skip":true}。

示例（正方体 E、F 分别为 A1B1、B1C1 中点，连 EF）：
{"shape":"cube","extraPoints":{"E":{"edge":["A1","B1"],"t":0.5},"F":{"edge":["B1","C1"],"t":0.5}},"extraSegments":[["E","F"]]}`

function extractJson(text) {
  const s = String(text || '')
  const start = s.indexOf('{')
  if (start < 0) throw new Error('无 JSON')
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return JSON.parse(s.slice(start, i + 1))
    }
  }
  throw new Error('JSON 不完整')
}

/** 校验并规范化 spec，非法直接抛错（绝不返回占位图） */
function validateSpec(spec) {
  if (spec?.skip === true) throw new Error('skip:题目不需要图')
  // 模板路径：坐标由 SHAPE_TEMPLATES 给定，只校验模板名与棱上点引用
  if (spec?.shape) {
    if (!SHAPE_TEMPLATES[spec.shape]) throw new Error(`未知模板 ${spec.shape}`)
    const tpl = SHAPE_TEMPLATES[spec.shape]
    for (const [name, def] of Object.entries(spec.extraPoints || {})) {
      if (Array.isArray(def?.at)) continue
      const edge = def?.edge
      if (!Array.isArray(edge) || edge.length !== 2 || !tpl.points[edge[0]] || !tpl.points[edge[1]]) {
        throw new Error(`extraPoints.${name} 引用了模板外顶点`)
      }
    }
    for (const e of [...(spec.extraSegments || []), ...(spec.extraDashed || [])]) {
      if (!Array.isArray(e) || e.length !== 2) throw new Error('额外连线格式非法')
      if (!tpl.points[e[0]] && !spec.extraPoints?.[e[0]]) throw new Error(`连线 ${e.join('-')} 含未知点`)
      if (!tpl.points[e[1]] && !spec.extraPoints?.[e[1]]) throw new Error(`连线 ${e.join('-')} 含未知点`)
    }
    return { ...spec, mode: 'solid' }
  }

  if (!spec || !['solid', 'plane', 'function'].includes(spec.mode)) throw new Error('mode 非法')
  const pts = spec.points
  if (!pts || typeof pts !== 'object' || !Object.keys(pts).length) throw new Error('缺少 points')
  for (const [k, v] of Object.entries(pts)) {
    if (!Array.isArray(v) || v.length < 2) throw new Error(`点 ${k} 坐标非法`)
    if (!v.every((n) => Number.isFinite(Number(n)))) throw new Error(`点 ${k} 含非数值`)
    if (spec.mode === 'solid' && v.length !== 3) throw new Error(`立体点 ${k} 必须是三元`)
  }
  for (const e of [...(spec.segments || []), ...(spec.dashed || [])]) {
    if (!Array.isArray(e) || e.length !== 2) throw new Error('边格式非法')
    if (!pts[e[0]] || !pts[e[1]]) throw new Error(`边 ${e.join('-')} 引用了不存在的点`)
  }
  // 去重：同一条边不同时做实线虚线
  const key = (a, b) => [a, b].sort().join('|')
  const dashKeys = new Set((spec.dashed || []).map(([a, b]) => key(a, b)))
  spec.segments = (spec.segments || []).filter(([a, b]) => !dashKeys.has(key(a, b)))
  return spec
}

async function fetchCandidates(limit) {
  // --from-gate：只处理质量门禁判为 missing（红色告警）的数学题，优先攻红
  if (process.argv.includes('--from-gate')) {
    const { rows } = await pool.query(`
      SELECT q.id, left(q.content, 900) AS content
      FROM question_figures f
      JOIN teacher_question_bank q ON q.id = f.question_id
      WHERE f.status = 'missing'
        AND q.subject = '数学'
        AND q.is_invalid IS NOT TRUE
        AND q.content ~* '棱锥|棱柱|正方体|长方体|三棱锥|四棱锥|三棱台|圆锥|圆柱|球|抛物线|椭圆|双曲线|函数'
      ORDER BY random()
      LIMIT $1
    `, [limit])
    return rows
  }
  const { rows } = await pool.query(`
    SELECT id, left(content, 900) AS content
    FROM teacher_question_bank
    WHERE is_invalid IS NOT TRUE
      AND content ~* '如图|下图'
      AND content !~* '<img'
      AND content ~* '棱锥|棱柱|正方体|长方体|三棱锥|四棱锥|三棱台|圆锥|圆柱|球|抛物线|椭圆|双曲线|函数'
    ORDER BY random()
    LIMIT $1
  `, [limit])
  return rows
}

async function main() {
  const rows = await fetchCandidates(LIMIT)
  console.log(`候选题目：${rows.length}，模式=${APPLY ? 'APPLY' : 'DRY-RUN'}`)
  const stat = { ok: 0, fail: 0, reasons: {} }
  const results = []

  for (const q of rows) {
    let spec
    try {
      const raw = await callDoubaoAI(SYSTEM, `题目：${q.content}`, { temperature: 0.1 })
      spec = validateSpec(extractJson(typeof raw === 'string' ? raw : raw?.text || raw?.content || ''))
    } catch (e) {
      stat.fail++
      const r = String(e.message).slice(0, 60)
      stat.reasons[r] = (stat.reasons[r] || 0) + 1
      console.log(`  ✗ ${q.id} spec: ${r}`)
      continue
    }

    try {
      const { png, warnings } = await renderTextbookFigure(spec)
      const fileName = `ggb_textbook_${q.id}.png`
      if (APPLY) {
        fs.mkdirSync(FIG_DIR, { recursive: true })
        fs.writeFileSync(path.join(FIG_DIR, fileName), png)
        const url = `${PUB_BASE}/${fileName}`
        const imgTag = `<img src="${url}" class="question-figure" alt="教材规范配图" />`
        // ⚠ 关键：q.content 是 SELECT 时截断的 900 字片段，绝不能直接写回库。
        // 只对库中完整 content 做「去旧图 + 追加新图」的 SQL 正则替换，题干正文一字不动。
        await pool.query(
          `UPDATE teacher_question_bank
             SET content = regexp_replace(content, '<img\\b[^>]*>', '', 'gi') || $2,
                 updated_at = now()
           WHERE id = $1`,
          [q.id, imgTag]
        )
        // 回写图形资产状态：重绘产出直接 approved（结构化 spec + 确定性渲染）
        await pool.query(
          `INSERT INTO question_figures
             (question_id, seq, type, source, status, confidence, issues, image_url, spec)
           VALUES ($1, 1, $2, 'redraw', 'approved', 0.92, '[]'::jsonb, $3, $4::jsonb)
           ON CONFLICT (question_id, seq) WHERE status <> 'rejected'
           DO UPDATE SET type=EXCLUDED.type, source='redraw', status='approved',
             confidence=0.92, issues='[]'::jsonb, image_url=EXCLUDED.image_url,
             spec=EXCLUDED.spec, updated_at=now()`,
          [q.id, spec.mode === 'function' ? 'function' : 'geometry', url, JSON.stringify(spec)]
        )
      } else {
        fs.writeFileSync(`/tmp/preview_${q.id.slice(0, 8)}.png`, png)
      }
      stat.ok++
      results.push({ id: q.id, mode: spec.mode, bytes: png.length, warnings })
      console.log(`  ✓ ${q.id} ${spec.mode} ${png.length}B warnings=${JSON.stringify(warnings)}`)
    } catch (e) {
      stat.fail++
      const r = 'render:' + String(e.message).slice(0, 50)
      stat.reasons[r] = (stat.reasons[r] || 0) + 1
      console.log(`  ✗ ${q.id} render: ${e.message}`)
    }
  }

  console.log('结果：', JSON.stringify(stat))
  await closeGgb()
  await pool.end()
}
main().catch(async (e) => { console.error(e); try { await closeGgb() } catch {} ; process.exit(1) })
