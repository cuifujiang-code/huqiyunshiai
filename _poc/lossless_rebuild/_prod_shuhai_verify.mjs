import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
const imp = (p) => import(pathToFileURL(p).href)
const fga = await imp('/var/teacher-api/server/agent/figureAgentTools.js')
const pdfMod = await imp('/var/teacher-api/server/paperTools/handoutStudioPdf.js')

// 用生产已落盘的 clean 底图（deploy_shuhai 已上传 aux_overlay.png 作为输入源）
const subj = '/var/teacher-api/_samples/prism_clean.png'
let overlay = ''
try {
  const b64 = fs.readFileSync(subj).toString('base64')
  const r = fga.runCvFigureTool('clean_overlay', {
    subject_image: 'data:image/png;base64,' + b64,
    vertex_binding: { A: 2, B: 1, C: 4, A1: 5, B1: 0, C1: 3 },
    auxiliary_lines: [{ from: 'A1', to: 'C', color: [230, 28, 28] }],
  })
  overlay = 'data:image/png;base64,' + r.overlay_image_base64
  console.log('CV_OK verts=' + (r.vertices || []).length + ' lines=' + JSON.stringify(r.drawn_lines))
} catch (e) { console.log('CV_FAIL ' + e.message) }

const html = '<h1>数海漫游 · 生产真机验证</h1>' +
  '<h2>例1 · 三棱柱垂面证明</h2>' +
  '<p>如图，三棱柱 <span data-math-block="0" data-math="ABC-A_1B_1C_1">ABC-A₁B₁C₁</span>，且 ' +
  '<span data-math-block="0" data-math="AB=AC">AB=AC</span>，' +
  '<span data-math-block="0" data-math="AE \\perp BC">AE⊥BC</span>。</p>' +
  '<blockquote><p>解析：连接 A₁C（红色辅助线），由 BC⊥AE 得证。</p></blockquote>' +
  (overlay ? '<div class="aux-figure"><img src="' + overlay + '"><div class="aux-cap">红色辅助线 A₁C（CV 像素对齐）</div></div>' : '') +
  '<div class="answer-line"><span class="ans-highlight">AA₁ ⊥ 平面 ABC</span></div>' +
  '<div class="comment-box"><b>点睛评析</b>：取中点是找垂面高频入口。</div>'

try {
  const buf = await pdfMod.generateHandoutPdf({ html, title: '数海漫游_生产验证', template: 'handout' })
  fs.writeFileSync('/tmp/shuhai_prod_verify.pdf', buf)
  console.log('PDF_OK bytes=' + buf.length)
} catch (e) { console.log('PDF_FAIL ' + e.message); process.exit(1) }
