/**
 * 钱包并发安全测试（2026-11-27 安全加固验证）
 *
 * 方法：读取真实的 server/teacher/walletStore.js 源码，仅把顶部 pg 连接池加载段
 *       替换为注入的 MockPool（实现 BEGIN/COMMIT/FOR UPDATE 行锁/唯一索引语义），
 *       其余扣费/加积分/退款业务逻辑一字不改地运行。
 *
 * 由于本地无 PostgreSQL，使用内存事务模拟；验证的是改造后的业务逻辑正确性。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MockPool } from './mockPg.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const SRC = path.join(ROOT, 'server/teacher/walletStore.js')
const OUT = path.join(HERE, '_walletStore_under_test.mjs')

let source = fs.readFileSync(SRC, 'utf8')
// 替换 pg 加载段（import createRequire ... const { Pool } = pg）为 mock 注入
const start = source.indexOf("import { createRequire } from 'node:module'")
const end = source.indexOf('const { Pool } = pg') + 'const { Pool } = pg'.length
if (start < 0 || end < start) throw new Error('无法定位 walletStore 的 pg 加载段，测试中止')
source = source.slice(0, start) + 'const { Pool } = globalThis.__MOCK_PG__' + source.slice(end)
fs.writeFileSync(OUT, source)

const mockPool = new MockPool()
globalThis.__MOCK_PG__ = { Pool: class extends MockPool { constructor() { super(); return mockPool } } }

const store = await import(pathToFileURL(OUT).href + '?t=' + Date.now())

let passed = 0; let failed = 0
function ok(cond, name, detail = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`) } else { failed++; console.log(`  ❌ ${name} ${detail}`) }
}

console.log('\n=== 测试 1：同一 refId 并发 20 次扣费，只能扣 1 次 ===')
mockPool.setBalance('U1', 100)
const ref = 'exam:CONCURRENT-001'
const r1 = await Promise.all(
  Array.from({ length: 20 }, () => store.consumeCredits({ userId: 'U1', action: 'exam_build_docx', refId: ref }))
)
const okCount = r1.filter((r) => r.ok).length
const dupCount = r1.filter((r) => r.duplicate).length
const txns1 = mockPool.getTxns('U1').filter((t) => t.ref_id === ref)
ok(txns1.length === 1, `流水仅 1 条（实际 ${txns1.length}）`)
ok(mockPool.getBalance('U1') === 95, `余额只扣 5 分（实际 ${mockPool.getBalance('U1')}）`)
ok(dupCount === 19, `19 次识别为重复（实际 ${dupCount}）`)
console.log(`     okCount=${okCount}, dupCount=${dupCount}`)

console.log('\n=== 测试 2：不同 refId 并发 10 次扣费，余额正确递减 ===')
mockPool.setBalance('U2', 100)
const r2 = await Promise.all(
  Array.from({ length: 10 }, (_, i) => store.consumeCredits({ userId: 'U2', action: 'paper_deep_analysis', refId: `deep:${i}` }))
)
ok(r2.every((r) => r.ok), '10 次全部成功')
ok(mockPool.getBalance('U2') === 0, `余额 100-10*10=0（实际 ${mockPool.getBalance('U2')}）`)
ok(mockPool.getTxns('U2').length === 10, `10 条流水（实际 ${mockPool.getTxns('U2').length}）`)

console.log('\n=== 测试 3：余额不足拦截，余额不为负 ===')
mockPool.setBalance('U3', 3)
const r3 = await store.consumeCredits({ userId: 'U3', action: 'paper_deep_analysis', refId: 'deep:low' })
ok(r3.ok === false && r3.code === 'INSUFFICIENT_CREDITS', '余额不足返回 402 语义')
ok(mockPool.getBalance('U3') === 3, '余额未被扣成负数')

console.log('\n=== 测试 4：同一个 consumeRefId 退款幂等（只退一次） ===')
mockPool.setBalance('U4', 100)
await store.consumeCredits({ userId: 'U4', action: 'paper_deep_analysis', refId: 'refund-src-001' })
const beforeRefund = mockPool.getBalance('U4')
const rf = await Promise.all([
  store.refundByConsumeRef({ userId: 'U4', consumeRefId: 'refund-src-001' }),
  store.refundByConsumeRef({ userId: 'U4', consumeRefId: 'refund-src-001' }),
  store.refundByConsumeRef({ userId: 'U4', consumeRefId: 'refund-src-001' }),
])
const refundTxns = mockPool.getTxns('U4').filter((t) => t.ref_id === 'refund:refund-src-001')
ok(refundTxns.length === 1, `退款流水仅 1 条（实际 ${refundTxns.length}）`)
ok(mockPool.getBalance('U4') === beforeRefund + 10, `余额只返还一次 +10（实际 ${mockPool.getBalance('U4')}，期望 ${beforeRefund + 10}）`)
ok(rf.every((r) => r.ok || r.duplicate), '退款调用均返回成功/重复')

console.log('\n=== 测试 5：无原扣费流水时拒绝退款 ===')
const rf2 = await store.refundByConsumeRef({ userId: 'U4', consumeRefId: 'NOT-EXIST' })
ok(rf2.ok === false && rf2.code === 'NO_ORIGINAL_CHARGE', '无原流水时拒绝（返回 NO_ORIGINAL_CHARGE）')

console.log('\n=== 测试 6：rechargeByOrder 直接入账已被彻底关闭 ===')
let blocked = false
try { await store.rechargeByOrder({ userId: 'U5', planId: 'experience', orderNo: 'x' }) }
catch (e) { blocked = e.code === 'DIRECT_RECHARGE_DISABLED' }
ok(blocked, 'rechargeByOrder 抛错 DIRECT_RECHARGE_DISABLED')

console.log('\n=== 测试 7：未验签的订单入账被拒绝（rechargeByPaidOrder 金额校验）===')
await store.createRechargeOrder({ userId: 'U6', planId: 'experience' })
// 构造金额不符的回调：期望服务端金额校验拒绝
let amountBlocked = false
try {
  // 取刚创建的订单号
  const orderNo = [...mockPool.orders.keys()].find((k) => mockPool.orders.get(k).user_id === 'U6')
  await store.rechargeByPaidOrder({ orderNo, expectedAmountCents: 1 }) // 故意传错金额
} catch (e) { amountBlocked = /金额不一致/.test(e.message) }
ok(amountBlocked, '金额不符时拒绝入账')

console.log(`\n========== 结果：${passed} 通过 / ${failed} 失败 ==========`)
process.exit(failed > 0 ? 1 : 0)
