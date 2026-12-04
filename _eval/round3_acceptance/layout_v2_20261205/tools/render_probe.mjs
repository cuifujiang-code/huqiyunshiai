#!/usr/bin/env node
/**
 * render_probe.mjs —— 受控「同尺寸渲染比对」：用 reference-paper.docx 的段落结构（无缩进、12pt、宋体）
 * 生成一页 A4 试卷探针，用于 h2 / 题号 / 题干首行 / 回行的坐标 before-after 对比。
 *
 * 三个变体（--tag 决定输出目录）：
 *   withhash          —— 大题标题带 "## "（正常 Markdown）
 *   nohash            —— 大题标题缺 "## "（v1 线上证据里实际出现过的 OCR 形态，被当正文段落缩进 1.9em）
 *   withhash_noseal   —— showSeal=false：验证讲义模式下整个 seal-area 不输出
 *
 * 用法（cwd=teacher-api）：
 *   node --env-file=../.env --env-file=../.env.local \
 *     ../_eval/round3_acceptance/layout_v2_20261205/tools/render_probe.mjs --tag=v2
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NEW = path.resolve(HERE, '..')
const REPO = path.resolve(NEW, '..', '..', '..')
const API_ROOT = path.join(REPO, 'teacher-api')
const arg = (k, d) => { const hit = process.argv.find((a) => a.startsWith(`--${k}=`)); return hit ? hit.slice(k.length + 3) : d }
const tag = arg('tag', 'v2')
const outDir = path.join(NEW, tag === 'v1' ? 'v1_baseline_local' : tag, 'probe')
mkdirSync(outDir, { recursive: true })

const engine = await import(pathToFileURL(path.join(API_ROOT, 'server', 'paperTools', 'examLayoutEngine.js')).href)

const withHash = `# 2027届高三九月考试数学科试题

（满分150分．考试时间120分钟．）

## 一、选择题：本题共8小题，每小题5分，共40分．在每小题给出的四个选项中，只有一项是符合题目要求的．

1. 已知集合 $A=\\{x\\mid -1<x<3\\}$，$B=\\{x\\mid x\\ge 2\\}$，则 $A\\cup B=$（   ）

A. $\\{x\\mid x\\ge -1\\}$ B. $\\{x\\mid x>2\\}$ C. $\\{x\\mid x<3\\}$ D. $\\{x\\mid x\\ge 3\\}$

## 四、解答题：本大题共5小题，共77分．解答应写出文字说明，证明过程或演算步骤．

15. 设公比为 $q$ 的等比数列 $\\{a_n\\}$ 的前 $n$ 项和为 $S_n$，且 $S_1=1$，$S_2=2$，$S_3=3$，请写出所有满足条件的数列，并说明理由以及每一项的取值范围与相关性质，并求出该数列前若干项之和的表达式，最后讨论其单调性。

（1）求 $a_1$ 与 $q$；

（2）记 $b_n=a_n+n$，求数列 $\\{b_n\\}$ 的前 $n$ 项和 $T_n$，并证明 $T_n>0$。
`

const noHash = withHash.replace(/^## /gm, '')
const layout = { paperSize: 'A4', pageNumbers: true, answerSpace: 38 }

const variants = [
  ['withhash', withHash, layout],
  ['nohash', noHash, layout],
  ['withhash_noseal', withHash, { ...layout, showSeal: false }],
]
const meta = []
for (const [name, md, lay] of variants) {
  // showSeal=false 时 HTML 里必须完全没有 seal-area（开关语义证据）
  const html = engine.buildExamHtml(engine.markdownToExamBodyHtml(md, [], lay), '版式探针（reference 结构）', lay)
  const hasSealArea = html.includes('class="seal-area"')
  const t0 = Date.now()
  const buf = await engine.generateExamPdf({ markdown: md, figures: [], title: '版式探针（reference 结构）', layout: lay })
  const out = path.join(outDir, `probe_${name}.pdf`)
  writeFileSync(out, buf)
  meta.push({ variant: name, out, showSeal: lay.showSeal !== false, html_has_seal_area: hasSealArea, bytes: buf.length, ms: Date.now() - t0 })
  console.log(`[probe] ${tag} ${name} -> ${out} (${buf.length} bytes, seal-area in html=${hasSealArea}, ${Date.now() - t0}ms)`)
}
writeFileSync(path.join(outDir, '_probe_meta.json'), JSON.stringify({ tag, at: new Date().toISOString(), items: meta }, null, 1), 'utf8')
