/**
 * 黄金测试集 · 裸考评测（第一阶段）
 * ------------------------------------------------------------------
 * 对 10 道题依次跑三智能体断言，输出真实通过率，不做任何美化。
 *
 * 运行位置：本地 E:\华祺云师AI\_eval 或生产 /var/teacher-api/_eval
 * （断言模块用 ../../teacher-api/... 相对路径，两边都成立）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PARENT = path.resolve(HERE, '..')
// 兼容两种布局：本地 E:/华祺云师AI/_eval 与生产 /var/teacher-api/_eval
const APP_ROOT = path.basename(PARENT) === 'teacher-api' ? PARENT : path.join(PARENT, 'teacher-api')
for (const f of [path.join(APP_ROOT, '.env'), path.join(APP_ROOT, '.env.local'), path.join(HERE, '..', '.env.local')]) {
  try {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim()
    }
  } catch { /* ignore */ }
}

const { assertParse } = await import('./assertions/parse_assert.mjs')
const { assertLayout } = await import('./assertions/layout_assert.mjs')
const { assertAspectPreserved, assertGgbVision } = await import('./assertions/draw_assert.mjs')
const { pathToFileURL } = await import('node:url')
const { invokeTool } = await import(pathToFileURL(path.join(APP_ROOT, 'server/agent/toolRegistry.js')).href)

const DATASET = path.join(HERE, 'golden_dataset', 'questions.json')
const questions = JSON.parse(fs.readFileSync(DATASET, 'utf8'))

const ARTIFACT_DIR = process.env.EVAL_ARTIFACT_DIR || path.join('/tmp', 'golden_eval')
fs.mkdirSync(ARTIFACT_DIR, { recursive: true })

const ctx = {
  userId: 'a0000000-0000-4000-8000-000000009999',
  traceId: `eval-${Date.now()}`,
  artifactDir: ARTIFACT_DIR,
  stepResults: {},
}

/** 兜底 Markdown：解析失败时仍能独立评测排版环节 */
function fallbackMarkdown(q) {
  const stem = String(q.content_html || '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
  const isSolution = /解答|证明/.test(q.question_type)
  const head = isSolution ? '## 三、解答题' : '## 一、单选题'
  const opts = Array.isArray(q.options) && q.options.length
    ? q.options.map((o) => String(o).trim()).join('\n')
    : ''
  return `# 试卷名称：评测卷\n\n${head}\n1. ${stem}\n${opts}`
}

/** 下载远程图片为 data URL */
async function fetchAsDataUrl(url) {
  if (!url) return null
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!r.ok) return null
    const buf = Buffer.from(await r.arrayBuffer())
    const mime = r.headers.get('content-type') || 'image/png'
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch { return null }
}

const results = []

for (const q of questions) {
  const row = { case_id: q.case_id, category: q.category, note: q.note, parse: null, layout: null, draw: null }
  console.log(`\n──── ${q.case_id} [${q.category}] ${q.note}`)

  // ① 解析断言
  try {
    row.parse = await assertParse({
      ocr_text: q.ocr_text,
      required_options: q.expect.required_options,
      require_summary: q.expect.require_summary,
      case_id: q.case_id,
      answer: q.answer,
    })
  } catch (e) {
    row.parse = { agent: 'parse', case_id: q.case_id, passed: false, score: 0, checks: [{ key: 'fatal', label: '解析', pass: false, detail: (e?.message || e).slice(0, 80) }] }
  }
  console.log(`  解析: ${row.parse.passed ? 'PASS' : 'FAIL'} · ${row.parse.checks.map((c) => `${c.label}=${c.pass ? '✓' : '✗'}(${c.detail})`).join(' | ')}`)

  // ② 排版断言（用解析产物；解析无产物则兜底）
  const mdForLayout = (row.parse.markdown && row.parse.markdown.trim()) || fallbackMarkdown(q)
  try {
    row.layout = assertLayout({
      markdown: mdForLayout,
      figures: [],
      layout: { columns: 1, answerSpace: 'medium' },
      is_solution: q.expect.require_answer_space,
      case_id: q.case_id,
    })
  } catch (e) {
    row.layout = { agent: 'layout', case_id: q.case_id, passed: false, score: 0, checks: [{ key: 'fatal', label: '排版', pass: false, detail: (e?.message || e).slice(0, 80) }] }
  }
  console.log(`  排版: ${row.layout.passed ? 'PASS' : 'FAIL'} · ${row.layout.checks.map((c) => `${c.label}=${c.pass ? '✓' : '✗'}(${c.detail})`).join(' | ')}`)

  // ③ 绘图断言
  //   3a 原图比例（对有真实输入的带图题）
  if (q.has_figure && !q.force_missing_figure && q.figure_src) {
    const dataUrl = await fetchAsDataUrl(q.figure_src)
    if (!dataUrl) {
      row.draw = { agent: 'draw', case_id: q.case_id, passed: false, score: 0, checks: [{ key: 'aspect', label: '宽高比误差<2%', pass: false, detail: '原图下载失败' }] }
    } else {
      const r = await invokeTool('Tool_CleanAndOverlay', { subject_image: dataUrl }, ctx)
      const outPath = r.success ? r.data?.artifacts?.cleaned?.path : null
      if (outPath) {
        const tmpIn = path.join(ARTIFACT_DIR, `${q.case_id}_input.png`)
        fs.writeFileSync(tmpIn, Buffer.from(dataUrl.split(',')[1], 'base64'))
        row.draw = await assertAspectPreserved({ case_id: q.case_id, inputPath: tmpIn, outputPath: outPath })
      } else {
        row.draw = { agent: 'draw', case_id: q.case_id, passed: false, score: 0, checks: [{ key: 'aspect', label: '宽高比误差<2%', pass: false, detail: `CV 清洗失败：${r.error?.message || '无产物'}` }] }
      }
    }
    console.log(`  绘图: ${row.draw.passed ? 'PASS' : 'FAIL'} · ${row.draw.checks.map((c) => `${c.label}=${c.pass ? '✓' : '✗'}(${c.detail})`).join(' | ')}`)
  }
  //   3b GGB 拓扑（对翻折题）
  else if (q.category === 'fold') {
    const ggbArgs = {
      subject: '数学', grade_level: '高中', title: '评测翻折图', stem: q.ocr_text.slice(0, 300),
      geometry_constraints: {
        vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
        hinge: ['A', 'C'], moving_points: ['D'],
        faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
      },
      dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
      keyframes: [0, 45, 90],
    }
    const g = await invokeTool('Tool_MakeDynamicGGB', ggbArgs, ctx)
    const frames = g.success ? (g.data?.artifacts?.frames || []) : []
    const frame = frames.find((f) => Number(String(f.name).match(/frame_(\d+)/)?.[1]) === 45) || frames[Math.floor(frames.length / 2)] || frames[0]
    if (frame?.path) {
      const b64 = fs.readFileSync(frame.path).toString('base64')
      row.draw = await assertGgbVision({ case_id: q.case_id, stem: q.ocr_text.slice(0, 600), frameBase64: b64 })
    } else {
      row.draw = { agent: 'draw', case_id: q.case_id, passed: false, score: 0, checks: [{ key: 'ggb_vision', label: 'GGB 拓扑审查', pass: false, detail: `GGB 生成失败：${g.error?.message || '无帧'}` }] }
    }
    console.log(`  绘图: ${row.draw.passed ? 'PASS' : 'FAIL'} · ${row.draw.checks.map((c) => `${c.label}=${c.pass ? '✓' : '✗'}(${c.detail})`).join(' | ')}`)
  } else {
    row.draw = { agent: 'draw', case_id: q.case_id, skipped: true, passed: null }
    console.log('  绘图: —— 本题无图且非翻折，跳过')
  }

  results.push(row)
}

// ── 汇总 ──
function rate(list, agent) {
  const valid = list.filter((r) => r[agent] && r[agent].passed !== null && !r[agent].skipped)
  const pass = valid.filter((r) => r[agent].passed).length
  return { pass, total: valid.length, pct: valid.length ? Math.round((pass / valid.length) * 100) : null }
}

const parseRate = rate(results, 'parse')
const layoutRate = rate(results, 'layout')
const drawRate = rate(results, 'draw')

const summary = {
  generated_at: new Date().toISOString(),
  total_cases: results.length,
  parse: parseRate,
  layout: layoutRate,
  draw: drawRate,
  overall_pass: results.filter((r) => r.parse?.passed && r.layout?.passed && (!r.draw || r.draw.skipped || r.draw.passed)).length,
  rows: results.map((r) => ({
    case_id: r.case_id, category: r.category,
    parse: r.parse?.passed ?? null, layout: r.layout?.passed ?? null, draw: r.draw?.skipped ? 'skip' : (r.draw?.passed ?? null),
    parse_checks: r.parse?.checks, layout_checks: r.layout?.checks, draw_checks: r.draw?.checks,
  })),
}

const outPath = path.join(HERE, 'golden_dataset', 'last_eval_result.json')
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8')

// ── 控制台表格 ──
console.log('\n' + '='.repeat(72))
console.log('黄金测试集 · 裸考结果（不美化）')
console.log('='.repeat(72))
console.log('case  category        解析   绘图    排版')
for (const r of summary.rows) {
  const f = (v) => v === null ? ' — ' : v === 'skip' ? 'skip' : (v ? 'PASS' : 'FAIL')
  console.log(`${r.case_id}  ${String(r.category).padEnd(14)}  ${f(r.parse).padEnd(5)} ${f(r.draw).padEnd(6)} ${f(r.layout)}`)
}
console.log('-'.repeat(72))
console.log(`解析智能体：${parseRate.pass}/${parseRate.total} = ${parseRate.pct}%`)
console.log(`绘图智能体：${drawRate.pass}/${drawRate.total} = ${drawRate.pct}%`)
console.log(`排版智能体：${layoutRate.pass}/${layoutRate.total} = ${layoutRate.pct}%`)
console.log(`全环节一次通过：${summary.overall_pass}/${results.length}`)
console.log(`结果已写入 ${outPath}`)
