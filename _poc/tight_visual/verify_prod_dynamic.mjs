/** 生产环境真机验证：直接调用注册表中的 Tool_MakeDynamicGGB */
import fs from 'node:fs'
import dotenv from '/var/teacher-api/node_modules/dotenv/lib/main.js'
import { invokeTool } from '/var/teacher-api/server/agent/toolRegistry.js'

dotenv.config({ path: '/var/teacher-api/.env.local', override: true })

const ctx = {
  userId: 'prod_verify',
  traceId: 'prod_verify_' + Date.now(),
  artifactDir: '/var/teacher-api/artifacts/agent',
}

const r = await invokeTool('Tool_MakeDynamicGGB', {
  subject: '数学',
  grade_level: '高中',
  title: '生产验证 · 正方形沿对角线翻折',
  stem: '将正方形ABCD沿对角线AC翻折，观察翻折角θ从0°到90°的变化。',
  geometry_constraints: {
    vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
    hinge: ['A', 'C'],
    moving_points: ['D'],
    faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
  },
  dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
  keyframes: [0, 45, 90],
}, ctx)

console.log('SUCCESS =', r.success)
if (!r.success) {
  console.log('ERROR =', JSON.stringify(r.error))
  process.exit(1)
}
const a = r.data?.artifacts || {}
console.log('ANIMATION =', JSON.stringify(r.data?.animation))
console.log('FRAMES =', (a.frames || []).length)
for (const [k, v] of Object.entries(a)) {
  if (Array.isArray(v)) for (const f of v) console.log(`${k}: ${f.name} ${fs.existsSync(f.path) ? fs.statSync(f.path).size + 'B' : 'MISSING'}`)
  else if (v?.path) console.log(`${k}: ${v.name} ${fs.existsSync(v.path) ? fs.statSync(v.path).size + 'B' : 'MISSING'}`)
}
