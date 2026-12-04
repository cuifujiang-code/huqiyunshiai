import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

process.env.REPORT_DOCX_PORT = '8899'
process.env.REPORT_DOCX_HOST = '127.0.0.1'

const ROOT = process.cwd()
const { buildStructuredDocx } = await import(
  pathToFileURL(path.join(ROOT, 'teacher-api/server/paperTools/imageToWord.js')).href
)

const b64 = (p) => fs.readFileSync(path.join(ROOT, p)).toString('base64')

const md = `# 2026届高三数学立体几何专项测试卷

[[EXAM_HEADER]]

## 二、解答题：本题共 2 小题，共 24 分。

1. 如图，在四棱锥 $P-ABCD$ 中，底面 $ABCD$ 是矩形，$E,F$ 分别是棱 $BC,PD$ 的中点。

（1）证明：$CF\\parallel$ 平面 $PAE$；

（2）若 $PA\\perp$ 平面 $ABCD$，且 $PA=AB=2$，$AD=1$，求二面角 $P-AE-D$ 的余弦值。

[[FIG:qfig_1]]

2. 如图，圆 $O$ 的半径为 $1$，$AB$ 为直径，$C$ 为圆上一点，且 $\\angle ABC=30^{\\circ}$，求 $\\triangle ABC$ 的面积。

[[FIG:qfig_2]]

## 参考答案与解析

**1.** **【答案】** （1）见解析；（2）$\\frac{\\sqrt{3}}{3}$

**【解析】**

::: {custom-style="Analysis"}

（1）取 $PA$ 中点 $G$，连接 $EG,FG$，由中位线性质得 $FG\\parallel AD$ 且 $FG=\\frac{1}{2}AD$；又 $EC\\parallel AD$ 且 $EC=\\frac{1}{2}AD$，故 $FG\\parallel EC$ 且 $FG=EC$，四边形 $CEGF$ 为平行四边形，所以 $CF\\parallel EG$。又 $EG\\subset$ 平面 $PAE$，故 $CF\\parallel$ 平面 $PAE$。

（2）以 $A$ 为原点建立空间直角坐标系，平面 $ABCD$ 的法向量 $\\vec{n_1}=(0,0,1)$，平面 $PAE$ 的法向量 $\\vec{n_2}=(1,-1,1)$，故 $\\cos\\theta=\\frac{|\\vec{n_1}\\cdot\\vec{n_2}|}{|\\vec{n_1}||\\vec{n_2}|}=\\frac{\\sqrt{3}}{3}$。

:::
`

const figures = [
  {
    id: 'qfig_1',
    dataUrl: `data:image/png;base64,${b64('_reports/走查/test_fig_pyramid.png')}`,
    caption: '四棱锥 P-ABCD',
    source: 'question',
  },
  {
    id: 'qfig_2',
    dataUrl: `data:image/png;base64,${b64('_reports/走查/test_fig_two.png')}`,
    caption: '圆 O',
    source: 'question',
  },
]

const r = await buildStructuredDocx(
  { markdown: md, figures },
  {
    title: '2026届高三数学立体几何专项测试卷',
    referenceDoc: 'exam',
    layout: { header: { left: '2026年11月30日 数学作业', right: '' } },
  },
)

const out = path.join(ROOT, '_reports/走查/终极对标卷_v7_立体几何.docx')
fs.writeFileSync(out, r.buffer)
console.log('OUT', out)
console.log('WARN', JSON.stringify(r.warnings))
console.log('MATH', JSON.stringify(r.math))
