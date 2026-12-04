/**
 * 全自动教研流水线 v2（扁平 Markdown 结构，避免 JSON 转义地狱）
 *
 * 输出结构只有 4 个字段，正文用 Markdown 字符串承载：
 *   { geometry_md, coordinate_md, figure, conclusion }
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderTextbookFigure, closeGgb } from '../server/paperTools/ggbTextbookFigure.js'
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

const exercises = JSON.parse(fs.readFileSync('/tmp/jy/exercises.json', 'utf8'))
const TARGET = Number(process.argv.find((a) => a.startsWith('--n='))?.slice(4)) || 12

const STRATEGY = {
  self_check: { label: '基础过关', focus: '重步骤：每一步写全，定理与辅助线逐一交代，不跳步', steps: '4~5' },
  example: { label: '典例精析', focus: '重思路：先点破为什么这样想，再展开双解法', steps: '3~4' },
  advanced: { label: '拔尖微专题', focus: '重方法迁移：突出模型识别与通法', steps: '3' },
}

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
    else if (c === '}') {
      d--
      if (d === 0) {
        const raw = s.slice(i, k + 1)
        try { return JSON.parse(raw) } catch { return JSON.parse(repairBs(raw)) }
      }
    }
  }
  return null
}
function repairBs(s) {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\') { out += ch; continue }
    const n = s[i + 1]
    if (n === undefined) { out += '\\\\'; continue }
    if ('\\"/bfnrt'.includes(n)) { out += ch + n; i++; continue }
    if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5; continue }
    out += '\\\\'
  }
  return out
}

const GEN = (level) => `你是特级高中数学教师，为教辅书写"${STRATEGY[level].label}"层级的双解法解析。

只输出一个 JSON 对象，只有 4 个字段，正文全部是 Markdown 字符串（不要嵌套数组）：

{
  "geometry_md": "**核心思路**：……\\n**所用定理**：……\\n**辅助线**：取 PB 中点 E，连接 EF。为什么：构造中位线得平行。\\n**第一步：xxx**\\n推导正文（公式用 $...$）\\n**第二步：xxx**\\n……\\n**第三步：xxx**\\n……",
  "coordinate_md": "**建系**：以 A 为原点，AB、AD、AP 分别为 x、y、z 轴。\\n**第一步：写坐标**\\n$A(0,0,0)$、$B(2,0,0)$……\\n**第二步：求法向量**\\n设 $\\overrightarrow{n}=(x,y,z)$，由 … 解得 …\\n**第三步：求夹角**\\n……",
  "figure": {"shape": "pyramid4", "apex": "P", "midpoints": [{"name": "E", "edge": "PB"}, {"name": "F", "edge": "PC"}], "auxiliary": [["E", "F"]]},
  "conclusion": "最终答案"
}

figure 说明（★不要写任何坐标数值，全部由模板计算）：
- shape：pyramid4 四棱锥 / pyramid3 三棱锥 / prism3 三棱柱 / prism4 四棱柱 / cube 正方体 / cuboid 长方体
- apex：顶点字母
- midpoints：需标注的中点及所在棱
- auxiliary：辅助线，用点上名字表示
- 非标准多面体（球、圆锥、轨迹）则 figure 填 null

写作要求：
1. ${STRATEGY[level].focus}，共 ${STRATEGY[level].steps} 步；
2. 几何法必须写明：用哪条定理、辅助线怎么作、为什么这样作；
3. 坐标法必须写明：建系依据、关键点坐标、法向量方程；
4. 公式用规范 LaTeX（\\\\frac、\\\\sqrt、\\\\perp、\\\\parallel、\\\\overrightarrow），向量一律 \\\\overrightarrow{AB}；
5. 禁止"易得/显然/由题意可知"；
6. ★ 因为正文是 Markdown 字符串，换行必须写成 \\n，LaTeX 反斜杠必须双写成 \\\\\\\\；不要在 points 等字段里放任何数字以外的内容。`

const REVIEW = `你是教研组长，审查青年教师的双解法解析。只输出 JSON：
{"pass":true/false,"score":0-100,"issues":["具体问题"],"suggestion":"改进建议"}

审查清单：
1 几何法是否写明用哪条定理；2 辅助线怎么作；3 为什么这样作；
4 坐标法建系依据；5 关键点坐标是否列全；6 法向量方程；
7 两法结论是否一致；8 是否有跳步；9 LaTeX 是否规范（向量用 \\overrightarrow）。`

function shapeFromStem(t) {
  if (/正方体/.test(t)) return 'cube'
  if (/长方体/.test(t)) return 'cuboid'
  if (/三棱柱|直三棱柱|正三棱柱/.test(t)) return 'prism3'
  if (/四棱柱|平行六面体/.test(t)) return 'prism4'
  if (/四棱锥/.test(t)) return 'pyramid4'
  if (/三棱锥|四面体/.test(t)) return 'pyramid3'
  return null
}
function edgeToPair(edge) {
  const s = String(edge || '').replace(/\s/g, '')
  const m = s.match(/^([A-Z]\d?)([A-Z]\d?)$/)
  return m ? [m[1], m[2]] : []
}
const BASE = { A: [0, 0], B: [2, 0], C: [2, 2], D: [0, 2], A1: [0, 0], B1: [2, 0], C1: [2, 2], D1: [0, 2] }
function apexOverride(shape, apex, stem) {
  if (!apex || !/^(pyramid4|pyramid3)$/.test(shape)) return undefined
  const m = stem.match(/([A-D])\s*[A-Z]{0,2}\s*⊥\s*(?:平面|底面)/)
  const foot = m ? m[1] : null
  if (foot && BASE[foot]) return { [apex]: [BASE[foot][0], BASE[foot][1], 2] }
  return undefined
}

async function solve(it, idx) {
  const stem = it.body.replace(/\[\[IMG:[^\]]+\]\]/g, '〔见图〕').slice(0, 900)
  let feedback = ''
  let best = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    const raw = await callDoubaoAI(GEN(it.level), `题目：\n${stem}\n${feedback ? `\n上一轮审查意见（逐条修正）：\n${feedback}` : ''}`, { temperature: attempt === 1 ? 0.35 : 0.15 })
    const d = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
    if (!d || !d.geometry_md) { feedback = '上次缺少 geometry_md 字段或不是合法 JSON'; continue }
    const rRaw = await callDoubaoAI(REVIEW, `题目：\n${stem}\n\n几何法：\n${String(d.geometry_md).slice(0, 2600)}\n\n坐标法：\n${String(d.coordinate_md).slice(0, 2600)}`, { temperature: 0.1 })
    const rev = extractJson(typeof rRaw === 'string' ? rRaw : (rRaw?.text || rRaw?.content || '')) || { pass: false, score: 0, issues: ['审查不可解析'] }
    console.log(`  [${idx}] 例${it.ex_no} 第${attempt}轮 score=${rev.score} pass=${rev.pass} ${JSON.stringify(rev.issues || []).slice(0, 80)}`)
    best = { draft: { ...d, review: rev }, review: rev, round: attempt }
    if (rev.pass || Number(rev.score) >= 78) return best
    feedback = `得分 ${rev.score}。问题：\n- ${(rev.issues || []).join('\n- ')}`
  }
  return best
}

async function main() {
  const byLevel = { self_check: [], example: [], advanced: [] }
  for (const it of exercises) byLevel[it.level]?.push(it)
  const quota = { self_check: Math.round(TARGET * 0.6), example: 0, advanced: 0 }
  quota.example = Math.max(1, TARGET - quota.self_check)
  const picked = []
  for (const lvl of ['self_check', 'example', 'advanced']) {
    picked.push(...byLevel[lvl].filter((x) => (x.has_3d || x.has_figure_ref) && x.chars < 460).slice(0, quota[lvl]))
  }
  console.log(`精选 ${picked.length} 道 ${JSON.stringify(quota)}`)

  fs.mkdirSync('/tmp/jy/figs', { recursive: true })
  const solved = []
  for (let i = 0; i < picked.length; i++) {
    const it = picked[i]
    try {
      const r = await solve(it, i + 1)
      let figFile = null
      if (r?.draft) {
        const fspec = r.draft.figure
        const shape = (fspec && fspec.shape) || shapeFromStem(it.body)
        if (shape) {
          try {
            const extraPoints = {}
            for (const mp of (fspec?.midpoints || [])) {
              if (mp?.name && mp?.edge) extraPoints[mp.name] = { edge: edgeToPair(mp.edge), t: 0.5 }
            }
            const names = ['A', 'B', 'C', 'D', 'A1', 'B1', 'C1', 'D1'].concat(Object.keys(extraPoints))
            const aux = (fspec?.auxiliary || []).map((e) => (Array.isArray(e) ? e : []))
              .filter((e) => e.length === 2 && names.includes(e[0]) && names.includes(e[1]))
            const out = await renderTextbookFigure({
              shape,
              points: apexOverride(shape, fspec?.apex || 'P', it.body),
              extraPoints,
              extraSegments: aux,
              captions: Object.fromEntries(Object.keys(extraPoints).map((k) => [k, k])),
            })
            figFile = `/tmp/jy/figs/e${i + 1}.png`
            fs.writeFileSync(figFile, out.png)
          } catch (e) { console.log(`  [${i + 1}] 配图失败 ${e.message.slice(0, 60)}`) }
        }
      }
      solved.push({ ...it, draft: r?.draft || null, review: r?.review || null, figFile })
    } catch (e) {
      solved.push({ ...it, draft: null, review: null, figFile: null, fail: String(e.message).slice(0, 80) })
    }
  }
  fs.writeFileSync('/tmp/jy/solved.json', JSON.stringify(solved, null, 1))
  const ok = solved.filter((s) => s.draft?.geometry_md).length
  const pass = solved.filter((s) => s.review?.pass || Number(s.review?.score) >= 78).length
  const fig = solved.filter((s) => s.figFile).length
  console.log(`\n结果：生成 ${ok}/${solved.length}，通过 ${pass}，配图 ${fig}`)
  await closeGgb()
}
main().catch(async (e) => { console.error(e); try { await closeGgb() } catch {} ; process.exit(1) })
