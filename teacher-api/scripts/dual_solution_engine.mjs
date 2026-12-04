/**
 * 教研级双解法引擎（含自我反思闭环）
 *
 * 流程：
 *   ① 生成：DeepSeek 出「几何法 + 坐标法」双解法 JSON
 *   ② 自审：另一个 AI 扮演"教研组长"，按硬标准审查（比例/虚实线/数形结合/辅助线是否明确）
 *   ③ 打回重写：不达标最多重试 3 次，每轮把审查意见回灌
 *   ④ 配图：把解析里提到的辅助线喂给 GGB，生成带辅助线的图
 *   ⑤ 排版：KaTeX 服务端预渲染 + 教辅样式，输出截图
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

const STEM = '如图，在四棱锥 $P-ABCD$ 中，底面 $ABCD$ 是边长为 2 的正方形，$PA \\perp$ 底面 $ABCD$，点 $E$、$F$ 分别为 $PB$、$PC$ 的中点。\n（1）证明：$EF \\parallel$ 平面 $PAD$；\n（2）若 $PA=2$，求平面 $AEF$ 与平面 $ABCD$ 夹角的余弦值。'

const GEN_SYSTEM = `你是特级高中数学教师，为教辅书写"典例精析"级别的解析。只输出 JSON，不要 markdown 代码块。

输出结构：
{
  "level": "典例精析",
  "geometry": {
    "keyIdea": "<一句话点出几何法的核心思路>",
    "theorems": ["用到的定理1", "定理2"],
    "auxiliary": [{"desc": "取 PB 中点 E，连接 EF、AE、AF", "why": "构造中位线得平行"}],
    "steps": [{"title": "第一步：xxx", "body": "<含 LaTeX 的推导，行内 $...$>"}]
  },
  "coordinate": {
    "setup": "<如何建系：以 A 为原点，AB、AD、AP 分别为 x、y、z 轴>",
    "points": {"A": [0,0,0], "B": [2,0,0]},
    "normals": [{"plane": "AEF", "normal": [1,1,1], "note": "由法向量求法"}],
    "steps": [{"title": "第一步：建系写坐标", "body": "..."}]
  },
  "conclusion": "<最终答案>"
}

硬要求：
1. 几何法必须写明用哪条定理、辅助线怎么作（取谁的中点、连哪条线）、为什么这样作；
2. 坐标法必须写清建系依据、每个关键点坐标、法向量怎么算（列方程）；
3. 两个方法都要有数形结合的意识（把代数结论翻译成图形关系）；
4. 公式用规范 LaTeX：\\frac{}{}、\\sqrt{}、\\perp、\\parallel、\\vec{}、\\cdot；
5. 步骤 3~5 步，每步要有代数过程，禁止"易得""显然"。`

const REVIEW_SYSTEM = `你是教研组长，负责审查青年教师的解析稿件。审查极其严格。

审查清单（逐条判定）：
1. 几何法是否明确写出「用哪条定理」？
2. 几何法是否明确写出「辅助线怎么作」（取谁的中点/连哪条线）？
3. 是否解释了「为什么这样作辅助线」（构造中位线/构造平行四边形等）？
4. 坐标法是否写明「建系依据」（以谁为原点、三条轴分别沿哪条棱）？
5. 坐标法是否列出「每个关键点的坐标」和「法向量的求解方程」？
6. 两法结论是否一致？
7. 是否有"易得/显然/由题意可知"这类跳步表述？
8. 公式是否为规范 LaTeX？

只输出 JSON：
{"pass": true/false, "score": 0-100, "issues": ["具体问题1", "具体问题2"], "suggestion": "一句话改进建议"}`

/**
 * 修复 JSON 字符串里的非法 LaTeX 反斜杠：
 * 模型常直接写 \parallel / \frac（\p \f 不是合法 JSON 转义），
 * 这里把非法的单反斜杠补成双反斜杠，合法转义原样保留。
 */
function sanitizeJsonBackslashes(s) {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\') { out += ch; continue }
    const next = s[i + 1]
    if (next === undefined) { out += '\\\\'; continue }
    if (next === '\\' || next === '"' || next === '/' || next === 'b' || next === 'f'
      || next === 'n' || next === 'r' || next === 't') {
      out += ch + next; i++; continue
    }
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
      out += s.slice(i, i + 6); i += 5; continue
    }
    out += '\\\\'   // 非法转义 → 双写，交给 JSON.parse
  }
  return out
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
        try { return JSON.parse(raw) } catch { return JSON.parse(sanitizeJsonBackslashes(raw)) }
      }
    }
  }
  return null
}

/** ① 生成 + ② 自审 + ③ 打回重写 */
async function generateWithReflection() {
  let feedback = ''
  const history = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    const user = `题目：${STEM}\n${feedback ? `\n上一轮审查意见（必须逐条修正）：\n${feedback}\n` : ''}`
    const raw = await callDoubaoAI(GEN_SYSTEM, user, { temperature: attempt === 1 ? 0.3 : 0.15 })
    const draft = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
    if (!draft) { feedback = '上次输出不是合法 JSON，请只输出 JSON 对象'; history.push({ attempt, error: 'bad json' }); continue }

    const reviewRaw = await callDoubaoAI(
      REVIEW_SYSTEM,
      `题目：${STEM}\n\n待审稿件：\n${JSON.stringify(draft, null, 1).slice(0, 6000)}`,
      { temperature: 0.1 },
    )
    const review = extractJson(typeof reviewRaw === 'string' ? reviewRaw : (reviewRaw?.text || reviewRaw?.content || '')) || { pass: false, score: 0, issues: ['审查响应不可解析'] }
    history.push({ attempt, score: review.score, pass: review.pass, issues: review.issues })
    console.log(`  [自审 第${attempt}轮] pass=${review.pass} score=${review.score} issues=${JSON.stringify(review.issues || []).slice(0, 160)}`)

    // 通过标准：显式 pass，或得分 ≥85（容忍轻微瑕疵，记 warning）
    if (review.pass || Number(review.score) >= 85) {
      return { draft, review: { ...review, pass: true, tolerated: !review.pass }, history }
    }
    feedback = `得分 ${review.score}。问题：\n- ${(review.issues || []).join('\n- ')}\n改进建议：${review.suggestion || ''}`
  }
  // 三次仍未达标：返回最后一版并标注
  const raw = await callDoubaoAI(GEN_SYSTEM, `题目：${STEM}\n最后一次尝试，务必满足全部审查标准。`, { temperature: 0.1 })
  const draft = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
  return { draft, review: { pass: false, score: 0, issues: ['三轮未达标'] }, history }
}

const { draft, review, history } = await generateWithReflection()
fs.writeFileSync('/tmp/dual_solution.json', JSON.stringify({ draft, review, history }, null, 1))
console.log('最终自审:', review.pass, review.score, JSON.stringify(review.issues || []).slice(0, 120))

// ④ 辅助线配图
const fig = await renderTextbookFigure({
  shape: 'pyramid4',
  points: { P: [0, 0, 2] },                 // PA⊥底面 → P 在 A(0,0,0) 正上方，高=底边=2，比例 1:1
  extraPoints: {
    E: { edge: ['P', 'B'], t: 0.5 },        // E 为 PB 中点
    F: { edge: ['P', 'C'], t: 0.5 },        // F 为 PC 中点
  },
  extraSegments: [['E', 'F'], ['A', 'E'], ['A', 'F']],
  captions: { E: 'E', F: 'F' },
})
fs.writeFileSync('/tmp/dual_figure.png', fig.png)
console.log('配图', fig.png.length, 'bytes', JSON.stringify(fig.warnings))

// ⑤ 排版
const katexMod = await import('katex')
const katex = katexMod.default || katexMod
const KATEX_CSS = fs.readFileSync(path.join(root, 'node_modules/katex/dist/katex.min.css'), 'utf8')
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function md(text) {
  let s = esc(text)
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_m, e) => { try { return katex.renderToString(e.trim(), { displayMode: true, throwOnError: false, strict: false }) } catch { return _m } })
  s = s.replace(/\$([^$\n]+?)\$/g, (_m, e) => { try { return katex.renderToString(e.trim(), { displayMode: false, throwOnError: false, strict: false }) } catch { return _m } })
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  return s
}
const g = draft?.geometry || {}
const c = draft?.coordinate || {}
const b64 = fig.png.toString('base64')

const stepsHtml = (arr) => (arr || []).map((s) => `<div class="step"><div class="st">${esc(s.title || '')}</div><div class="sb">${md(s.body || '')}</div></div>`).join('')

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${KATEX_CSS}</style>
<style>
 body{font-family:"Noto Serif CJK SC",serif;color:#111;line-height:1.85;font-size:15px;margin:0;background:#fff}
 .wrap{max-width:820px;margin:0 auto;padding:32px 40px}
 .badge{display:inline-block;font-size:12px;padding:2px 10px;border-radius:11px;background:#eef3fb;color:#2b5797;margin-bottom:10px}
 h1{font-size:19px;margin:0 0 6px;letter-spacing:.5px}
 .stem{text-indent:0;margin:10px 0 16px;padding:12px 16px;background:#fafbfd;border-left:3px solid #2b5797}
 .fig{text-align:center;margin:14px 0}
 .fig img{max-width:52%}
 .cap{font-size:12.5px;color:#666;margin-top:4px}
 h2{font-size:16px;margin:24px 0 10px;padding:6px 0 6px 10px;border-left:4px solid #2b5797;background:linear-gradient(90deg,#f4f7fc,transparent)}
 h3{font-size:14px;color:#1a3d6d;margin:14px 0 6px}
 .step{margin:8px 0 8px 6px;padding-left:10px;border-left:2px solid #e3e9f2}
 .st{font-weight:700;color:#1a3d6d;font-size:14px}
 .sb{margin-top:2px;text-align:justify}
 .aux{background:#fff9ec;border:1px solid #f0e0bc;border-radius:6px;padding:8px 12px;margin:8px 0;font-size:14px}
 .aux b{color:#8a6d1f}
 .concl{margin-top:18px;padding:10px 14px;background:#f2f8f2;border-left:3px solid #2e7d32;font-weight:600}
 .meta{font-size:12px;color:#888;margin-top:20px;border-top:1px dashed #ddd;padding-top:8px}
</style></head><body><div class="wrap">
 <div class="badge">${esc(draft?.level || '典例精析')} · 双解法（几何法 + 坐标法）</div>
 <h1>四棱锥中的线面平行与二面角</h1>
 <div class="stem">${md(STEM)}</div>
 <div class="fig"><img src="data:image/png;base64,${b64}"/><div class="cap">图 1　四棱锥 P-ABCD（E、F 分别为 PB、PC 中点）</div></div>

 <h2>【几何法】</h2>
 <p><b>核心思路：</b>${md(g.keyIdea || '')}</p>
 <p><b>用到定理：</b>${(g.theorems || []).map((t) => esc(t)).join('；')}</p>
 ${(g.auxiliary || []).map((a) => `<div class="aux"><b>辅助线：</b>${md(a.desc || '')}　<b>为什么：</b>${md(a.why || '')}</div>`).join('')}
 ${stepsHtml(g.steps)}

 <h2>【坐标法】</h2>
 <p><b>建系：</b>${md(c.setup || '')}</p>
 ${stepsHtml(c.steps)}
 ${(c.normals || []).length ? `<h3>法向量</h3>${(c.normals || []).map((n) => {
   const nv = Array.isArray(n.normal) ? `(${n.normal.join(',')})` : String(n.normal || '')
   return `<p>平面 ${esc(n.plane)} 的法向量 $\\vec{n}=${nv}$。${md(n.note || '')}</p>`
 }).join('')}` : ''}

 <div class="concl">结论：${md(draft?.conclusion || '')}</div>
 <div class="meta">教研自审：${review.pass ? '通过' : '未达标'}（得分 ${review.score}）｜重试轮次 ${history.length}｜问题：${(review.issues || []).join('；') || '无'}</div>
</div></body></html>`

fs.writeFileSync('/tmp/dual_page.html', html)
console.log('html', html.length, 'bytes')

const { default: puppeteer } = await import('puppeteer')
const browser = await puppeteer.launch({
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
  headless: 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setCacheEnabled(false)
await page.setViewport({ width: 960, height: 1400, deviceScaleFactor: 2 })
await page.goto(`file:///tmp/dual_page.html?v=${Date.now()}`, { waitUntil: 'networkidle0', timeout: 60000 })
await new Promise((r) => setTimeout(r, 1500))
await page.screenshot({ path: `/tmp/dual_page_${Date.now()}.png`, fullPage: true })
const latest = fs.readdirSync('/tmp').filter((f) => f.startsWith('dual_page_') && f.endsWith('.png')).sort().pop()
fs.copyFileSync(`/tmp/${latest}`, '/tmp/dual_page.png')
console.log('screenshot', latest)
await browser.close()
await closeGgb()
