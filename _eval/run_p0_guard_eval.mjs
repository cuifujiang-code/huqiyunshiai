/**
 * run_p0_guard_eval.mjs —— P0 底层重构验收（本地进程内，真实 AI）
 * ------------------------------------------------------------------
 * 验证四件事：
 *   1. 正常题：确定性断言 + 粗粒度语义 + 画面质量 三道门禁仍能通过。
 *   2. 视觉服务宕机：必须 **立即挂起**（status=need_manual, autoFixCount=0），
 *      而不是傻傻重试 5 轮。
 *   3. 记忆库复用前确定性复核：题干没有的点，从记忆里带进来必须被拒。
 *   4. 并发闸门：同时最多 3 条流水线，其余排队。
 *
 * 用法：node _eval/run_p0_guard_eval.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

// 加载本地密钥（与既有验收脚本一致）
for (const f of [path.join(ROOT, '.env.local'), path.join(ROOT, 'teacher-api', '.env.local'), path.join(ROOT, '.env')]) {
  try {
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^([A-Za-z0-9_]+)=(.*)$/)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim()
    }
  } catch { /* ignore */ }
}

// 兼容两种目录：本地 E:/华祺云师AI/{_eval,teacher-api}；线上 /var/teacher-api/_eval
const APP_ROOT = fs.existsSync('/var/teacher-api/server') ? '/var/teacher-api' : path.join(ROOT, 'teacher-api')
const mod = (rel) => import(pathToFileURL(path.join(APP_ROOT, rel)).href)
const { commander } = await mod('server/agent/MasterCommander.js')
const { guardMemoryParams } = await mod('server/agent/memoryBank.js')
const { assertFigureGeometry } = await mod('server/paperTools/figureGeometryAssert.js')
const { FixerAgent } = await mod('server/agent/FixerAgent.js')
const { gateStats } = await mod('server/agent/concurrencyGate.js')

const results = []
const rec = (name, pass, detail) => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`)
}

// ── 0. 确定性几何断言：标准模板全绿 ──
{
  const specs = [
    ['cube', { shape: 'cube' }],
    ['cuboid', { shape: 'cuboid' }],
    ['pyramid4 铁块', { shape: 'pyramid4', base: { kind: 'square', side: 2 } }],
    ['pyramid4 菱形底', { shape: 'pyramid4', base: { kind: 'rhombus', side: 2, angleDeg: 60 } }],
    ['pyramid4 PA⊥底', { shape: 'pyramid4', apexAt: 'A', apexHeight: 2 }],
    ['pyramid3', { shape: 'pyramid3' }],
    ['prism3', { shape: 'prism3' }],
    ['prism4', { shape: 'prism4' }],
  ]
  const fails = []
  for (const [name, spec] of specs) {
    const r = assertFigureGeometry(spec)
    if (!r.ok) fails.push(`${name}: ${r.checks.filter((c) => !c.ok).map((c) => c.detail).join(';')}`)
  }
  rec('确定性几何断言（8 种标准体）', fails.length === 0, fails.length ? fails.join(' | ') : '8/8 全绿，视觉模型不参与判拓扑')
}

// ── 1. 正常题：三道门禁应通过 ──
{
  const t0 = Date.now()
  const out = await commander.run({
    agentType: 'figure',
    caseId: `p0-normal-${Date.now()}`,
    payload: { stem: '如图，把一个正四棱锥铁块 P-ABCD 加热熔铸，底面 ABCD 是正方形，求该正四棱锥的表面积。' },
    expected: { stem: '正四棱锥铁块' },
  })
  const shape = out.product?.spec?.shape || '-'
  rec('正常题：正四棱锥铁块', out.status === 'success' && out.qa?.verdict === 'PASS',
    `status=${out.status} qa=${out.qa?.verdict} shape=${shape} 重试=${out.product?.retried ? '是' : '否'} 耗时=${((Date.now() - t0) / 1000).toFixed(1)}s`)
}

// ── 1b. 自愈：虚实线错标 → 遮挡复算（autoHidden），不是让视觉模型再猜 ──
{
  const badSpec = {
    shape: 'pyramid4', base: { kind: 'square', side: 2 },
    extraPoints: { E: { edge: ['P', 'C'], t: 0.5 } },
    extraSegments: [['A', 'C']],   // 底面对角线被误标为实线（几何上在体后被遮挡）
  }
  const before = assertFigureGeometry(badSpec)
  const issues = before.checks.filter((c) => !c.ok).map((c) => ({ code: c.code, label: c.name, detail: c.detail, fatal: true }))
  const t0 = Date.now()
  try {
    const fixed = await new FixerAgent({}).fix({
      agentType: 'figure',
      product: { spec: badSpec, stem: '正四棱锥 P-ABCD，E 为 PC 中点', dataUrl: 'data:image/png;base64,placeholder' },
      issues, attempt: 1, expected: {}, problemText: '正四棱锥 P-ABCD',
    })
    const after = assertFigureGeometry(fixed.product.spec)
    rec('自愈：虚实线错标→遮挡复算', after.ok,
      `修复前失败项=${issues.map((i) => i.code).join(',')} → 修复后 ok=${after.ok} strategy=${fixed.strategy} 耗时=${((Date.now() - t0) / 1000).toFixed(1)}s`)
  } catch (e) {
    rec('自愈：虚实线错标→遮挡复算', false, `修复抛错：${String(e?.message || e).slice(0, 100)}`)
  }
}

// ── 2. 视觉服务宕机：必须立即挂起，绝不空跑 5 轮 ──
{
  process.env.PAPER_VISION_FORCE_DOWN = '1'
  const t0 = Date.now()
  const out = await commander.run({
    agentType: 'figure',
    caseId: `p0-vision-down-${Date.now()}`,
    payload: { stem: '如图，在正方体 ABCD-A1B1C1D1 中，E 是棱 CC1 的中点，求异面直线 AE 与 BD1 所成的角。' },
    expected: { stem: '正方体' },
  })
  delete process.env.PAPER_VISION_FORCE_DOWN
  const task = commander.getTask(out.taskId)
  const hung = out.status === 'need_manual' && (task?.autoFixCount || 0) === 0
  rec('视觉服务宕机：立即挂起不空转', hung,
    `status=${out.status} autoFixCount=${task?.autoFixCount ?? '-'} attempt=${task?.attempt ?? '-'} 耗时=${((Date.now() - t0) / 1000).toFixed(1)}s error=${String(out.error || '').slice(0, 70)}`)
}

// ── 3. 记忆库复用前确定性复核 ──
{
  const stem = '如图，在三棱锥 A-C-D 中，AC⊥CD，求二面角。'
  const bad = guardMemoryParams({
    stem,
    params: { constraints: { vertices: { A: [0, 0, 0], B: [1, 0, 0], C: [1, 1, 0], D: [0, 1, 0] }, hinge: ['A', 'C'], moving_points: ['B'] } },
  })
  const good = guardMemoryParams({
    stem,
    params: { constraints: { vertices: { A: [0, 0, 0], C: [1, 0, 0], D: [1, 1, 0] }, hinge: ['A', 'C'], moving_points: ['D'] } },
  })
  rec('记忆复核：拦截题干未出现的点 B', bad.ok === false,
    `ok=${bad.ok} reason=${bad.reason}`)
  rec('记忆复核：点集一致时放行', good.ok === true, `ok=${good.ok} reason=${good.reason}`)
}

// ── 4. 并发闸门：最多 3 条同时跑 ──
{
  let active = 0
  let peak = 0
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const { pipelineLimit } = await mod('server/agent/concurrencyGate.js')
  await Promise.all(Array.from({ length: 7 }, () => pipelineLimit(async () => {
    active += 1
    peak = Math.max(peak, active)
    await sleep(180)
    active -= 1
  })))
  const stats = gateStats()
  rec('并发闸门：峰值 ≤ 上限', peak <= stats.max, `峰值=${peak} 上限=${stats.max} 当前排队=${stats.pending}`)
}

// ── 汇总 ──
const pass = results.filter((r) => r.pass).length
console.log('\n' + '='.repeat(72))
console.log(`P0 验收：${pass}/${results.length} 通过`)
for (const r of results) console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}`)
console.log('='.repeat(72))

const outPath = path.join(HERE, 'golden_dataset', 'last_p0_guard_eval.json')
fs.writeFileSync(outPath, JSON.stringify({ at: new Date().toISOString(), results }, null, 2), 'utf8')
console.log('已写入', outPath)
process.exit(pass === results.length ? 0 : 1)
