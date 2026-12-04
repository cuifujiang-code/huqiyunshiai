/**
 * 合规红线 + 商业底线验证（2026-11-28）
 *
 * 1) 计费/账户/会员模块不再有任何 Supabase 客户端引入；
 * 2) 会员状态只来自本地 PG，支付验签后服务端才落库开通；
 * 3) 前端不存在可激活会员的函数，也不存在模拟支付回调；
 * 4) 额度扣减/冲正/开通均幂等，重复回调不会二次生效。
 *
 * 本地无 PG，使用 MockPoolV2 注入真实业务源码（仅替换连接池加载段）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MockPoolV2 } from './mockPgV2.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

let passed = 0
let failed = 0
function ok(cond, name, detail = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`) } else { failed++; console.log(`  ❌ ${name} ${detail}`) }
}

function sourceWithMockPool(src) {
  const start = src.indexOf("import { createRequire } from 'node:module'")
  const marker = 'const { Pool } = pg'
  const end = src.indexOf(marker) + marker.length
  if (start < 0 || end < marker.length) throw new Error('无法定位 pg 加载段')
  return 'const { Pool } = globalThis.__MOCK_PG__' + src.slice(end)
}

const pool = new MockPoolV2()
globalThis.__MOCK_PG__ = { Pool: class extends MockPoolV2 { constructor() { super(); return pool } } }

const quotaSrc = sourceWithMockPool(
  fs.readFileSync(path.join(ROOT, 'server/teacher/quotaStore.js'), 'utf8'),
)
const quotaOut = path.join(HERE, '_quotaStore_under_test.mjs')
fs.writeFileSync(quotaOut, quotaSrc)

let walletSrc = sourceWithMockPool(
  fs.readFileSync(path.join(ROOT, 'server/teacher/walletStore.js'), 'utf8'),
)
// 让动态导入指向被注入 mock 的 quotaStore 副本
walletSrc = walletSrc.replace(
  "await import('./quotaStore.js')",
  `await import('${pathToFileURL(quotaOut).href}')`,
)
const walletOut = path.join(HERE, '_walletStore_under_test.mjs')
fs.writeFileSync(walletOut, walletSrc)

const quota = await import(pathToFileURL(quotaOut).href + '?t=' + Date.now())
const wallet = await import(pathToFileURL(walletOut).href + '?t=' + Date.now())

console.log('\n=== 1. 静态扫描：核心计费/账户模块零 Supabase 客户端 ===')
const coreFiles = [
  'server/teacher/quotaStore.js',
  'server/teacher/paymentOrderStore.js',
  'server/teacher/walletStore.js',
  'server/teacher/quotaRoute.js',
  'server/teacher/paymentRoute.js',
  'server/teacher/walletRoute.js',
  'server/mockAuth.js',
  'teacher-api/server/teacher/quotaStore.js',
  'teacher-api/server/teacher/paymentOrderStore.js',
  'teacher-api/server/teacher/walletStore.js',
  'teacher-api/server/authLocal.js',
]
let supabaseHits = []
for (const rel of coreFiles) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  if (/@supabase\/supabase-js|createClient\s*\(|getSupabaseAdmin|SUPABASE_SERVICE_ROLE_KEY/.test(code)) {
    supabaseHits.push(rel)
  }
}
ok(supabaseHits.length === 0, '12 个核心文件无 Supabase 客户端/配置', supabaseHits.join(', '))

console.log('\n=== 2. 前端不存在本地激活会员 / 模拟支付回调 ===')
const srcTexts = []
for (const dir of ['src/context', 'src/lib', 'src/pages', 'src/components']) {
  const full = path.join(ROOT, dir)
  for (const entry of fs.readdirSync(full)) {
    if (!/\.(ts|tsx)$/.test(entry)) continue
    srcTexts.push({ rel: `${dir}/${entry}`, text: fs.readFileSync(path.join(full, entry), 'utf8') })
  }
}
const forbidden = ['activatePlan(', 'saveMembership(', 'consumeExamGeneration(', 'consumeDiagnosis(', 'mockPayNotify(']
const bannedHits = []
  for (const { rel, text } of srcTexts) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const token of forbidden) if (code.includes(token)) bannedHits.push(`${rel}:${token}`)
  }
ok(bannedHits.length === 0, '前端无本地激活/本地扣减/模拟回调', bannedHits.join(', '))
const ctx = fs.readFileSync(path.join(ROOT, 'src/context/MembershipContext.tsx'), 'utf8')
ok(ctx.includes('fetchMembershipStatus()'), '会员上下文启动时调用后端权威状态接口')
const ctxCode = ctx.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
ok(!/localStorage/.test(ctxCode), '会员上下文本身不读 localStorage')

console.log('\n=== 3. 默认免费状态：付费标志为 false ===')
const free = await quota.getMembershipStatus('U-FREE', 'student')
ok(free.membershipType === 'free' && free.isPaid === false, '未付费用户返回 free / isPaid=false')
ok(free.quota.diagnosis.allowed === true && free.quota.diagnosis.remaining === 1, '免费用户有 1 次诊断额度')

console.log('\n=== 4. 仅服务端支付回调能开通会员，重复回调不续期 ===')
const g1 = await quota.grantMembershipFromPaidOrder({ userId: 'U-PAID', planId: 'teacher_monthly', orderNo: 'ORD-1001' })
const paid = await quota.getMembershipStatus('U-PAID', 'teacher')
const firstExpiry = paid.expiresAt
ok(g1.ok && !g1.duplicate, '首次开通成功')
ok(paid.isPaid === true && paid.membershipType === 'teacher_monthly', '状态接口返回付费会员')
ok(!!firstExpiry && new Date(firstExpiry).getTime() > Date.now(), '服务端计算出有效期')
const g2 = await quota.grantMembershipFromPaidOrder({ userId: 'U-PAID', planId: 'teacher_monthly', orderNo: 'ORD-1001' })
const paidAgain = await quota.getMembershipStatus('U-PAID', 'teacher')
ok(g2.duplicate === true, '同一订单重复回调识别为幂等')
ok(paidAgain.expiresAt === firstExpiry, '到期时间未被二次延长')
ok(pool.grants.length === 1, `开通流水仅 1 条（实际 ${pool.grants.length}）`)

console.log('\n=== 5. 学生按次卡：支付到账后诊断额度 +1 ===')
await quota.grantMembershipFromPaidOrder({ userId: 'U-STU', planId: 'student_per_use', orderNo: 'ORD-1002' })
const stu = await quota.getMembershipStatus('U-STU', 'student')
ok(stu.isPaid === true && stu.quota.diagnosis.remaining === 1, '按次卡生效，诊断剩余 1 次')
await quota.consumeQuota('U-STU', 'student', 'diagnosis', 'diag:1')
const stuAfter = await quota.getMembershipStatus('U-STU', 'student')
ok(stuAfter.membershipType === 'free' && stuAfter.isPaid === false && stuAfter.quota.diagnosis.remaining === 1,
  '按次额度用完后回到免费态，首次免费诊断仍保留')

console.log('\n=== 6. 额度扣减超额拦截 + 幂等冲正 ===')
for (let i = 0; i < 3; i += 1) {
  const r = await quota.consumeQuota('U-FREE-EXAM', 'teacher', 'exam', `exam:${i}`)
  ok(r.ok, `教师免费第 ${i + 1} 次出题扣减成功`)
}
let exceeded = false
try { await quota.consumeQuota('U-FREE-EXAM', 'teacher', 'exam', 'exam:4') }
catch (e) { exceeded = e.code === 'QUOTA_EXCEEDED' }
ok(exceeded, '第 4 次被 QUOTA_EXCEEDED 拦截')
const rf1 = await quota.refundQuota({ userId: 'U-FREE-EXAM', consumeRefId: 'exam:2' })
const rf2 = await quota.refundQuota({ userId: 'U-FREE-EXAM', consumeRefId: 'exam:2' })
ok(rf1.ok && rf2.duplicate, '冲正幂等，重复调用不二次回补')
const afterRefund = await quota.getQuota('U-FREE-EXAM', 'teacher')
ok(afterRefund.exam.used === 2, `冲正后已用次数回到 2（实际 ${afterRefund.exam.used}）`)

console.log('\n=== 7. 同一扣减 refId 并发 10 次只扣 1 次 ===')
const concurrent = await Promise.all(
  Array.from({ length: 10 }, (_, i) => quota.consumeQuota('U-CONC', 'teacher', 'exam', `same:${i % 1}`)),
)
const dedups = concurrent.filter((r) => r.duplicate).length
ok(dedups === 9, `9 次识别为重复（实际 ${dedups}）`)
const cq = await quota.getQuota('U-CONC', 'teacher')
ok(cq.exam.used === 1, `仅扣 1 次（实际 ${cq.exam.used}）`)

console.log('\n=== 8. 支付回调入账：积分 + 会员一次到账，重复回调不重复 ===')
pool.setWallet('U-BUY', 0)
await wallet.createRechargeOrder({ userId: 'U-BUY', planId: 'teacher_yearly', role: 'teacher', channel: 'wechat' })
const orderNo = [...pool.orders.keys()].find((k) => pool.orders.get(k).user_id === 'U-BUY')
const w1 = await wallet.rechargeByPaidOrder({ orderNo, providerTradeNo: 'TX-1', expectedAmountCents: 39900 })
ok(w1.ok && w1.grant?.membershipType === 'teacher_yearly', '验签回调入账并开通年卡')
const buyStatus = await quota.getMembershipStatus('U-BUY', 'teacher')
ok(buyStatus.isPaid && buyStatus.membershipType === 'teacher_yearly', '状态接口反映年卡权益')
const w2 = await wallet.rechargeByPaidOrder({ orderNo, providerTradeNo: 'TX-1', expectedAmountCents: 39900 })
ok(w2.duplicate === true, '重复回调识别为重复')
ok(pool.grants.filter((g) => g.user_id === 'U-BUY').length === 1, '年卡开通流水仍只有 1 条')

console.log('\n=== 9. 金额不符 / 直接入账接口仍被拒绝 ===')
let amountBlocked = false
pool.setWallet('U-BAD', 0)
await wallet.createRechargeOrder({ userId: 'U-BAD', planId: 'experience', channel: 'wechat' })
const badOrder = [...pool.orders.keys()].find((k) => pool.orders.get(k).user_id === 'U-BAD')
try { await wallet.rechargeByPaidOrder({ orderNo: badOrder, expectedAmountCents: 1 }) }
catch (e) { amountBlocked = /金额不一致/.test(e.message) }
ok(amountBlocked, '回调金额不符拒绝入账')
let directBlocked = false
try { await wallet.rechargeByOrder({ userId: 'U-BAD', planId: 'teacher_yearly' }) }
catch (e) { directBlocked = e.code === 'DIRECT_RECHARGE_DISABLED' }
ok(directBlocked, '直接入账接口仍关闭')

console.log(`\n========== 结果：${passed} 通过 / ${failed} 失败 ==========`)
process.exit(failed > 0 ? 1 : 0)
