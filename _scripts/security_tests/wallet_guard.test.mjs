/** fail-close 验证：钱包服务异常时，enforceCredits 必须拦截（返回 null + 503），绝不免费放行 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const src = fs.readFileSync(path.join(ROOT, 'server/teacher/walletGuard.js'), 'utf8')

// 构造 mock：consumeCredits 抛异常
const mockStore = `
export const ACTION_COSTS = { paper_deep_analysis: 10 }
export const ACTION_LABELS = { paper_deep_analysis: '诊断' }
export async function consumeCredits() { throw new Error('DB CONNECTION LOST') }
`
const tmp = path.join(HERE, '_walletStore_throwing.mjs')
fs.writeFileSync(tmp, mockStore)
const guardSrc = src.replace(/from '\.\/walletStore\.js'/, `from '${pathToFileURL(tmp).href}'`)
const guardOut = path.join(HERE, '_walletGuard_under_test.mjs')
fs.writeFileSync(guardOut, guardSrc)
const { enforceCredits } = await import(pathToFileURL(guardOut).href + '?t=' + Date.now())

let status = null; let body = null
const res = {
  status(s) { status = s; return this },
  json(b) { body = b; return this },
}
const result = await enforceCredits({ body: {}, headers: {} }, res, 'paper_deep_analysis', 'U-FC')
let passed = 0, failed = 0
const ok = (c, n) => { if (c) { passed++; console.log('  ✅ ' + n) } else { failed++; console.log('  ❌ ' + n) } }
console.log('\n=== fail-close 验证 ===')
ok(result === null, '钱包异常时 enforceCredits 返回 null（拦截请求）')
ok(status === 503, `响应状态为 503（实际 ${status}）`)
ok(body?.code === 'WALLET_UNAVAILABLE', '错误码为 WALLET_UNAVAILABLE')
ok(!!body?.message?.includes('拦截'), '提示明确告知请求被拦截')
console.log(`\n========== ${passed} 通过 / ${failed} 失败 ==========`)
process.exit(failed ? 1 : 0)
