/**
 * 数海漫游级排版范本生成器
 *
 * 闭环：
 *  1) 真实调用 Tool_CleanAndOverlay 底层 CV 工具，在立体几何原图上叠加红色虚线辅助线 A₁C；
 *  2) 按数海漫游排版标准组装 HTML：答案荧光黄高亮 + 点睛评析绿框 + 辅助线配图 + 行内公式基线对齐；
 *  3) 调用生产 handoutStudioPdf 引擎生成范本 PDF（KaTeX 原生渲染 + printBackground）。
 */
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const imp = (p) => import(pathToFileURL(p).href)
const ROOT = path.resolve('E:/华祺云师AI')
const OUT = path.join(ROOT, '_poc/lossless_rebuild/out_shuhai')
fs.mkdirSync(OUT, { recursive: true })

// ── 1) 真实调用 CV 工具叠加红色辅助线 ──
const figureAgentTools = await imp(path.join(ROOT, 'teacher-api/server/agent/figureAgentTools.js'))
const subject = path.join(ROOT, '_poc/tight_visual/out/original_clean.png')
const subjectB64 = fs.readFileSync(subject).toString('base64')

// AI 语义绑定（字母→CV 交点编号）：来自 task2_ai_binding.json，A1=5, C=4
const vertex_binding = { A: 2, B: 1, C: 4, A1: 5, B1: 0, C1: 3 }
const auxiliary_lines = [{ from: 'A1', to: 'C', color: [230, 28, 28] }]

let overlayBase64 = ''
let cvDiagnostics = null
try {
  const r = figureAgentTools.runCvFigureTool('clean_overlay', {
    subject_image: 'data:image/png;base64,' + subjectB64,
    vertex_binding,
    auxiliary_lines,
  })
  overlayBase64 = r.overlay_image_base64 || ''
  fs.writeFileSync(path.join(OUT, 'aux_overlay.png'), Buffer.from(overlayBase64, 'base64'))
  cvDiagnostics = { vertices: (r.vertices || []).length, drawn_lines: r.drawn_lines, diagnostics: r.diagnostics }
  console.log('CV_TOOL_OK', JSON.stringify(cvDiagnostics))
} catch (e) {
  console.error('CV_TOOL_FAIL', e.message)
  process.exit(2)
}

const overlayDataUrl = 'data:image/png;base64,' + overlayBase64

// ── 2) 组装数海漫游排版 HTML（用 data-math 节点，后端统一 KaTeX 渲染） ──
// 经典立体几何题：斜三棱柱 ABC-A₁B₁C₁，侧面 BB₁C₁C ⊥ 底面 ABC，AB=AC，A₁B=A₁C
const html = `
<h1>立体几何 · 一线三等角的垂面证明</h1>
<p style="text-align:center;color:#5b6472;">华祺云师AI · 数海漫游排版范本 · 静动双轨几何引擎</p>

<h2>例1 · 三棱柱中的线面垂直</h2>
<p>如图，三棱柱 <span data-math-block="0" data-math="ABC-A_1B_1C_1">ABC-A₁B₁C₁</span> 中，侧面 <span data-math-block="0" data-math="BB_1C_1C">BB₁C₁C</span> ⊥ 底面 <span data-math-block="0" data-math="ABC">ABC</span>，且 <span data-math-block="0" data-math="AB=AC">AB=AC</span>，<span data-math-block="0" data-math="A_1B=A_1C">A₁B=A₁C</span>。</p>
<p>（1）证明：<span data-math-block="0" data-math="AA_1">AA₁</span> ⊥ 平面 <span data-math-block="0" data-math="ABC">ABC</span>；</p>

<blockquote>
<p><b>思路</b>：要证线面垂直，找垂面三步走——① 取底边中点；② 证线垂直于两条相交线；③ 由线面垂直判定收口。</p>
<p><b>解析步骤①</b>：取 <span data-math-block="0" data-math="BC">BC</span> 中点 <span data-math-block="0" data-math="E">E</span>，连接 <span data-math-block="0" data-math="AE">AE</span>、<span data-math-block="0" data-math="A_1E">A₁E</span>。由 <span data-math-block="0" data-math="AB=AC">AB=AC</span> 得 <span data-math-block="0" data-math="AE \\perp BC">AE⊥BC</span>；由 <span data-math-block="0" data-math="A_1B=A_1C">A₁B=A₁C</span> 得 <span data-math-block="0" data-math="A_1E \\perp BC">A₁E⊥BC</span>。</p>
<p><b>解析步骤②</b>：连接 <span data-math-block="0" data-math="A_1C">A₁C</span>（<span style="color:#b91c1c;">红色虚线辅助线</span>），构造平面 <span data-math-block="0" data-math="A_1EC">A₁EC</span>。因 <span data-math-block="0" data-math="BC \\perp AE">BC⊥AE</span> 且 <span data-math-block="0" data-math="BC \\perp A_1E">BC⊥A₁E</span>，故 <span data-math-block="0" data-math="BC \\perp">BC⊥</span> 平面 <span data-math-block="0" data-math="A_1EC">A₁EC</span>。</p>

<div class="aux-figure">
<img src="${overlayDataUrl}" alt="Tool_CleanAndOverlay 叠加的红色虚线辅助线 A₁C">
<div class="aux-cap">图：Tool_CleanAndOverlay 在原图上叠加红色虚线辅助线 A₁C（CV 像素级对齐顶点 A₁、C）</div>
</div>

<p><b>解析步骤③</b>：由侧面 <span data-math-block="0" data-math="BB_1C_1C \\perp">BB₁C₁C⊥</span> 平面 <span data-math-block="0" data-math="ABC">ABC</span>，且交线为 <span data-math-block="0" data-math="BC">BC</span>，而 <span data-math-block="0" data-math="A_1E \\perp BC">A₁E⊥BC</span>，故 <span data-math-block="0" data-math="A_1E \\perp">A₁E⊥</span> 平面 <span data-math-block="0" data-math="ABC">ABC</span>，从而 <span data-math-block="0" data-math="A_1E \\parallel AA_1">A₁E∥AA₁</span> 方向一致，得证。</p>
</blockquote>

<div class="answer-line"><span class="ans-highlight">AA₁ ⊥ 平面 ABC</span>（证毕）</div>

<div class="comment-box">
<b>核心考点</b>：<span class="kp-tag">线面垂直判定</span><span class="kp-tag">找垂面三步走</span><span class="kp-tag">面面垂直性质</span><br>
<b>点睛评析</b>：本题的“题眼”是 <span data-math-block="0" data-math="AB=AC">AB=AC</span> 与 <span data-math-block="0" data-math="A_1B=A_1C">A₁B=A₁C</span> 两个等腰条件——它们共同指向底边中点 <span data-math-block="0" data-math="E">E</span>。<b>凡见“两条等腰共底”，立刻想到取中点连中线</b>，这是立体几何找垂面的高频入口。红色辅助线 <span data-math-block="0" data-math="A_1C">A₁C</span> 把散落的垂直关系收拢进同一个平面 <span data-math-block="0" data-math="A_1EC">A₁EC</span>，是本题从“零散”到“成面”的关键一跃。
</div>
`

// ── 3) 调用生产 PDF 引擎 ──
const pdfMod = await imp(path.join(ROOT, 'teacher-api/server/paperTools/handoutStudioPdf.js'))
const pdfBuf = await pdfMod.generateHandoutPdf({
  html,
  title: '数海漫游排版范本 · 立体几何垂面证明',
  template: 'handout',
})
const pdfPath = path.join(OUT, '数海漫游排版范本.pdf')
fs.writeFileSync(pdfPath, pdfBuf)
console.log('PDF_OK', pdfPath, pdfBuf.length, 'bytes')

// 同时保存 HTML 供前端预览（用引擎同款 KaTeX 渲染 + 内联排版 CSS，与 PDF 完全一致）
const previewHtml = pdfMod.renderMathInHtml(html)
const previewCss = `
body{font-family:"Songti SC",SimSun,serif;font-size:15px;line-height:1.75;color:#1a1a1a;padding:30px 44px;}
h1{font-size:26px;text-align:center;} h2{font-size:19px;color:#1d4ed8;border-left:4px solid #1d4ed8;padding-left:12px;margin-top:24px;}
blockquote{margin:12px 0;padding:12px 16px;background:#f7f8fa;border-left:3px solid #c7d2fe;}
blockquote::before{content:'解析';display:block;font-weight:700;color:#1d4ed8;margin-bottom:6px;}
.answer-line{margin:10px 0;padding:8px 12px;background:#fffdf3;border-left:3px solid #f5c518;}
.answer-line::before{content:'答案';display:inline-block;margin-right:8px;font-size:13px;font-weight:700;color:#b7791f;background:#fff2a8;padding:1px 8px;border-radius:2px;}
.comment-box{margin:16px 0 8px;padding:12px 16px;background:#f0fdf4;border:1px solid #22c55e;border-left:4px solid #16a34a;border-radius:4px;color:#14532d;line-height:1.7;}
.comment-box::before{content:'点睛评析 · 考点总结';display:block;margin-bottom:6px;font-size:14px;font-weight:700;color:#15803d;}
.aux-figure{margin:12px 0;padding:8px;background:#fff;border:1px solid #fecaca;border-radius:4px;text-align:center;}
.aux-figure img{max-width:70%;} .aux-figure .aux-cap{font-size:13px;color:#b91c1c;}
.kp-tag{display:inline-block;margin:0 4px 3px 0;padding:1px 8px;border-radius:999px;background:#eaf1ff;color:#1d4ed8;font-size:12px;}
span[data-math-block="0"]{display:inline-block;vertical-align:baseline;line-height:inherit;}
span[data-math-block="0"] .katex{display:inline-block;vertical-align:baseline;font-size:1em;}
`
const katexCss = fs.readFileSync(require.resolve('katex/dist/katex.min.css'), 'utf8').replace(/url\(fonts\//g, 'url(https://huqiyunshiai.online/katex/fonts/)')
fs.writeFileSync(path.join(OUT, 'shuhai_model.html'), `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${katexCss}</style><style>${previewCss}</style></head><body>${previewHtml}</body></html>`)
console.log('HTML_OK', path.join(OUT, 'shuhai_model.html'))
