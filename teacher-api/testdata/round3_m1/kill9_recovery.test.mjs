/**
 * M1 kill -9 恢复测试（真实 PG + 真实 worker 进程）
 * 运行（在测试库环境）：
 *   PG_DATABASE=teacherapi_m1test AGENT_TEST_MODE=1 node teacher-api/testdata/round3_m1/kill9_recovery.test.mjs
 *
 * 验证：
 *   1. 任务落盘：pending/processing 都在 agent_tasks
 *   2. kill -9 后重启：processing 自动重排（attempt 1 < max 2）
 *   3. 再次 kill -9 后重启：超过 max_attempts → failed + WORKER_INTERRUPTED + interrupt_reason
 *   4. 恢复后不存在永久卡死的 processing
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.resolve(HERE, '..', '..')          // teacher-api
const ROOT = path.resolve(APP, '..')                 // repo root

process.env.PG_DATABASE = process.env.PG_DATABASE || 'teacherapi_m1test'
process.env.AGENT_TEST_MODE = '1'
process.env.AGENT_ARTIFACT_DIR = process.env.AGENT_ARTIFACT_DIR || '/tmp/m1-artifacts'
process.env.AGENT_WORKER_POLL_MS = '200'
process.env.AGENT_WORKER_HEARTBEAT_MS = '1000'
process.env.AGENT_WORKER_STALE_MS = '30000'

const store = await import(pathToFileURL(path.join(APP, 'server/agent/agentTaskStore.js')).href)
const pg = (await import('pg')).default

const OWNER = 'm1-test-owner'
const timeline = []
const checks = []
const t0 = Date.now()
const logEvent = (event, detail = '') => {
  const row = { at: new Date().toISOString(), ms: Date.now() - t0, event, detail }
  timeline.push(row)
  console.log(`[${String(row.ms).padStart(6)}ms] ${event}${detail ? ' :: ' + detail : ''}`)
}
const check = (name, pass, detail = '') => {
  checks.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

async function waitFor(fn, { timeout = 20000, interval = 200, label = 'condition' } = {}) {
  const end = Date.now() + timeout
  let last = null
  while (Date.now() < end) {
    last = await fn()
    if (last) return last
    await new Promise((r) => setTimeout(r, interval))
  }
  throw new Error(`等待超时：${label}（last=${JSON.stringify(last)}）`)
}

async function taskRow(taskId) {
  const c = new pg.Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    database: process.env.PG_DATABASE,
    user: process.env.PG_USER || 'teacherapi',
    password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  })
  await c.connect()
  try {
    const { rows } = await c.query('SELECT * FROM agent_tasks WHERE task_id=$1', [taskId])
    return rows[0] || null
  } finally { await c.end() }
}

async function migrate() {
  const c = new pg.Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    database: process.env.PG_DATABASE,
    user: process.env.PG_USER || 'teacherapi',
    password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  })
  await c.connect()
  try {
    for (const f of ['065_agent_tasks.sql', '067_agent_task_recovery.sql']) {
      const sql = fs.readFileSync(path.join(APP, 'migrations', f), 'utf8')
      await c.query(sql)
    }
    await c.query('TRUNCATE agent_data_assets, agent_tasks CASCADE')
    await c.query('TRUNCATE agent_worker_heartbeats')
  } finally { await c.end() }
}

function startWorker(tag) {
  const child = spawn(process.execPath, ['server/agent/agentWorkerBoot.js'], {
    cwd: APP,
    env: { ...process.env, AGENT_WORKER_ID: `m1-${tag}-${process.pid}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = []
  const collect = (buf) => {
    const s = String(buf)
    logs.push(s)
    process.stdout.write(`[${tag}] ${s}`)
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  return { child, logs, tag }
}

async function kill9(w, label) {
  logEvent(`${label}：SIGKILL`, `pid=${w.child.pid}`)
  try { process.kill(w.child.pid, 'SIGKILL') } catch { /* already dead */ }
  await new Promise((resolve) => {
    if (w.child.exitCode !== null) return resolve()
    w.child.once('exit', resolve)
    setTimeout(resolve, 3000)
  })
  logEvent(`${label}：进程已退出`, `code=${w.child.exitCode}`)
}

async function main() {
  logEvent('环境', `PG_DATABASE=${process.env.PG_DATABASE}`)
  await migrate()
  logEvent('迁移完成', '065 + 067')

  // 第一次启动
  const w1 = startWorker('w1')
  await waitFor(async () => {
    const c = new pg.Client({
      host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE, user: process.env.PG_USER || 'teacherapi',
      password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
    })
    await c.connect()
    try {
      const { rows } = await c.query('SELECT count(*)::int n FROM agent_worker_heartbeats')
      return rows[0].n > 0
    } finally { await c.end() }
  }, { label: 'worker 心跳注册' })
  logEvent('worker1 就绪')

  const task = await store.createTask({
    ownerId: OWNER, taskType: 'selftest_slow',
    params: { sleep_ms: 30000 }, maxAttempts: 2, message: 'M1 kill -9 测试任务',
  })
  logEvent('任务已落盘', `taskId=${task.taskId}`)

  const running1 = await waitFor(async () => {
    const r = await taskRow(task.taskId)
    return r && r.status === 'processing' && Number(r.attempt_count) === 1 ? r : null
  }, { label: '第一次 processing attempt=1' })
  check('任务落盘并进入 processing', true, `attempt=${running1.attempt_count} worker=${running1.worker_id}`)

  await kill9(w1, '第一次 kill -9')
  const afterKill1 = await taskRow(task.taskId)
  check('kill -9 后仍为 processing（等待恢复）', afterKill1.status === 'processing',
    `status=${afterKill1.status} attempt=${afterKill1.attempt_count}`)

  // 第二次启动：应自动重排并再次领取
  const w2 = startWorker('w2')
  const running2 = await waitFor(async () => {
    const r = await taskRow(task.taskId)
    return r && r.status === 'processing' && Number(r.attempt_count) === 2 ? r : null
  }, { label: '重启后 processing attempt=2' })
  check('重启后自动重排并再次执行', true, `attempt=${running2.attempt_count} worker=${running2.worker_id}`)
  check('重启日志包含恢复计数', w2.logs.join('').includes('重启恢复：重排 1 条'),
    (w2.logs.join('').match(/重启恢复：[^\n]*/) || ['(未找到)'])[0])

  await kill9(w2, '第二次 kill -9')

  // 第三次启动：attempt=2 >= max=2，应标记中断
  const w3 = startWorker('w3')
  const failed = await waitFor(async () => {
    const r = await taskRow(task.taskId)
    return r && r.status === 'failed' ? r : null
  }, { label: '超过重试上限后 failed' })
  check('超过 max_attempts 标记中断', failed.error_code === 'WORKER_INTERRUPTED',
    `status=${failed.status} code=${failed.error_code} reason=${failed.interrupt_reason}`)
  check('中断字段完整', Boolean(failed.interrupted_at) && Boolean(failed.interrupt_reason),
    `interrupted_at=${failed.interrupted_at} reason=${failed.interrupt_reason}`)

  const stuck = await store.listTasks(OWNER, { limit: 20, status: 'processing' })
  check('无永久卡死的 processing', stuck.length === 0, `processing=${stuck.length}`)

  // 清理 worker
  try { process.kill(w3.child.pid, 'SIGKILL') } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 300))

  const pass = checks.filter((c) => c.pass).length
  const report = {
    at: new Date().toISOString(),
    database: process.env.PG_DATABASE,
    taskId: task.taskId,
    timeline,
    checks,
    finalRow: failed,
    pass, total: checks.length,
  }
  fs.writeFileSync(path.join(HERE, 'kill9_recovery_report.json'), JSON.stringify(report, null, 2), 'utf8')
  const md = [
    '# M1 kill -9 恢复测试报告',
    '',
    `- 数据库：\`${process.env.PG_DATABASE}\``,
    `- 任务：\`${task.taskId}\`（selftest_slow，maxAttempts=2）`,
    `- 结论：**${pass}/${checks.length} 通过**`,
    '',
    '## 时间线',
    '| 相对时间 | 事件 | 详情 |',
    '|---|---|---|',
    ...timeline.map((x) => `| ${x.ms}ms | ${x.event} | ${String(x.detail).replace(/\|/g, '\\|')} |`),
    '',
    '## 断言',
    '| 断言 | 结果 | 详情 |',
    '|---|---|---|',
    ...checks.map((c) => `| ${c.name} | ${c.pass ? '✓' : '✗'} | ${String(c.detail).replace(/\|/g, '\\|')} |`),
    '',
    '## 最终任务行',
    '```json',
    JSON.stringify(failed, null, 2),
    '```',
  ].join('\n')
  fs.writeFileSync(path.join(HERE, 'kill9_recovery_report.md'), md, 'utf8')
  console.log(`\nM1 验收：${pass}/${checks.length} 通过`)
  console.log('报告：', path.join(HERE, 'kill9_recovery_report.md'))
  process.exit(pass === checks.length ? 0 : 1)
}

main().catch((e) => {
  console.error('M1 测试失败：', e?.stack || e)
  fs.writeFileSync(path.join(HERE, 'kill9_recovery_report.json'), JSON.stringify({
    at: new Date().toISOString(), error: String(e?.stack || e), timeline, checks,
  }, null, 2), 'utf8')
  process.exit(2)
})
