/**
 * P0 单测：CV 子进程（python）崩溃时，stdin EPIPE 不得拖垮 Node 进程。
 * 运行：node --env-file=../.env --env-file=../.env.local testdata/round3_tv_child_crash.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.resolve(HERE, '..')
const mod = (rel) => import(pathToFileURL(path.join(APP, rel)).href)

const results = []
const rec = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

// 造一个「立即崩溃」的子进程脚本：先退出，再让父进程写 stdin → EPIPE
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-crash-'))
const crashScript = path.join(tmp, 'crash.js')
fs.writeFileSync(crashScript, 'process.exit(3)\n', 'utf8')

let uncaught = null
const onUncaught = (e) => { uncaught = e }
process.once('uncaughtException', onUncaught)

const { _runCvForTest } = await mod('server/paperTools/tightVisual.js')

let rejected = false
let msg = ''
try {
  // 用 node 代替 python：立即 exit 3，模拟 python 崩溃；stdin 写入发生在进程退出后
  await _runCvForTest({ hello: 'x'.repeat(200000) }, 5000, process.execPath, crashScript)
} catch (e) {
  rejected = true
  msg = String(e?.message || e)
}
// 给 stdin error 事件一个 tick，确认没有 uncaught
await new Promise((r) => setTimeout(r, 120))
process.removeListener('uncaughtException', onUncaught)

rec('python 崩溃不拖垮 Node（无 uncaughtException）', uncaught === null, uncaught ? String(uncaught.message).slice(0, 120) : 'ok')
rec('子进程崩溃时 Promise 正常 reject（可被调用方 catch）', rejected, msg.slice(0, 120))
rec('失败信息可读（含 CV 引擎失败/进程异常）', /CV 引擎/.test(msg), msg.slice(0, 120))

// 再跑一次正常路径的后备检查：非崩溃脚本能拿到 JSON（用 node 打印 JSON）
const okScript = path.join(tmp, 'ok.js')
fs.writeFileSync(okScript, 'console.log(JSON.stringify({ ok: true , echoed: true }))\n', 'utf8')
let parsed = null
try { parsed = await _runCvForTest({ a: 1 }, 5000, process.execPath, okScript) } catch { parsed = null }
rec('正常子进程仍能返回 JSON（未破坏原路径）', parsed?.ok === true, JSON.stringify(parsed))

fs.rmSync(tmp, { recursive: true, force: true })
const pass = results.filter((r) => r.pass).length
console.log('\n' + '='.repeat(60))
console.log(`P0 子进程崩溃单测：${pass}/${results.length} 通过`)
console.log('='.repeat(60))
process.exit(pass === results.length ? 0 : 1)
