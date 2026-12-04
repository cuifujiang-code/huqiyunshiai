/** Agent Tool 注册与调用冒烟 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const reg = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/agent/toolRegistry.js')).href)
const router = await import(pathToFileURL(path.join(__dirname, '../../teacher-api/server/agent/AgentRouter.js')).href)

const wanted = ['Tool_GetQuestionVertices', 'Tool_CleanAndOverlay', 'Tool_MakeDynamicGGB']
const names = reg.listToolNames()
console.log('[registry] total=', names.length, ' present=', wanted.map((n) => `${n}:${names.includes(n)}`).join(' '))

const IMG = 'C:/Users/Administrator/WorkBuddy/2026-10-31-00-22-54/_temp/img_samples/before_after.png'
const BIND = { A: 3, B: 1, C: 5, A1: 2, B1: 0, C1: 4 }  // 当前 CV 检测顺序
const ctx = { userId: 'smoke_user', traceId: 'smoke_20261202', artifactDir: path.join(__dirname, 'out/agent_artifacts') }

let r1 = await reg.invokeTool('Tool_GetQuestionVertices', { subject_image: IMG, crop: [4, 42, 303, 322] }, ctx)
console.log('[vertices] success=', r1.success, 'count=', r1.data?.count, 'artifact=', r1.data?.artifact?.name, 'err=', r1.error?.message)

let r2 = await reg.invokeTool('Tool_CleanAndOverlay', {
  subject_image: IMG, crop: [4, 42, 303, 322], vertex_binding: BIND,
  auxiliary_lines: [{ from: 'A1', to: 'C' }],
}, ctx)
console.log('[overlay] success=', r2.success, 'drawn=', JSON.stringify(r2.data?.drawn_lines), 'artifacts=',
  Object.keys(r2.data?.artifacts || {}).map((k) => `${k}:${r2.data.artifacts[k]?.name}`).join(','), 'err=', r2.error?.message)

let r3 = await reg.invokeTool('Tool_MakeDynamicGGB', {
  subject: '数学', grade_level: '高中',
  geometry_constraints: {
    vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
    hinge: ['A', 'C'], moving_points: ['D'],
    faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
  },
  dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
  keyframes: [0, 45, 90],
}, ctx)
console.log('[dynamic] success=', r3.success, 'animation=', r3.data?.animation, 'artifacts=',
  Object.keys(r3.data?.artifacts || {}).map((k) => `${k}:${Array.isArray(r3.data.artifacts[k]) ? r3.data.artifacts[k].length : r3.data.artifacts[k]?.name}`).join(','), 'err=', r3.error?.message)

// 确定性降级也要路由到动态轨
const plan = router.fallbackPlanForTest
  ? router.fallbackPlanForTest('将正方形沿对角线翻折，生成动态3D演示讲义')
  : null
console.log('[router] exported fallbackPlan for test =', !!plan)

for (const a of [r1.data?.artifact, r2.data?.artifacts?.cleaned, r2.data?.artifacts?.overlay,
  r3.data?.artifacts?.ggb, r3.data?.artifacts?.preview]) {
  if (a?.path) console.log('[artifact]', a.name, fs.existsSync(a.path) ? fs.statSync(a.path).size + ' bytes' : 'MISSING')
}
console.log('SMOKE_DONE')
