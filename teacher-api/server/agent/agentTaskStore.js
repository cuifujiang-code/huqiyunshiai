/**
 * agentTaskStore.js —— 多智能体异步任务中枢的数据层
 *
 * 铁律：
 *  1. 前台只写 pending 并立刻返回；Worker 用 FOR UPDATE SKIP LOCKED 原子认领。
 *  2. 身份永远由 token 反查出的 ownerId 传入，不信请求体里的任何 userId。
 *  3. 质量闸门通过的产物才写 agent_data_assets（私有微调黄金语料）。
 */
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 6,
  idleTimeoutMillis: 10000,
})

export const TASK_STATUS = Object.freeze({
  PENDING: 'pending', PROCESSING: 'processing', SUCCESS: 'success', FAILED: 'failed',
})

export const TASK_TYPES = Object.freeze({
  PARSE_DOCUMENT: 'parse_document_lossless',
  DRAW_GGB: 'draw_geometry_ggb',
  STUDY_REPORT: 'generate_study_report',
  AGENT_RUN: 'agent_run',
})

function newTaskId() {
  return `agt_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`
}

function toPublic(row) {
  if (!row) return null
  let params = row.params_json
  let result = row.result_json
  if (typeof params === 'string') { try { params = JSON.parse(params) } catch { params = {} } }
  if (typeof result === 'string') { try { result = JSON.parse(result) } catch { result = null } }
  return {
    taskId: row.task_id,
    ownerId: row.owner_id,
    taskType: row.task_type,
    status: row.status,
    progress: Number(row.progress) || 0,
    message: row.message || '',
    params,
    result,
    resultPath: row.result_path || null,
    error: row.error_code ? { code: row.error_code, message: row.error_message } : null,
    traceId: row.trace_id || null,
    attemptCount: Number(row.attempt_count) || 0,
    maxAttempts: Number(row.max_attempts) || 2,
    heartbeatAt: row.heartbeat_at ? new Date(row.heartbeat_at).toISOString() : null,
    interruptedAt: row.interrupted_at ? new Date(row.interrupted_at).toISOString() : null,
    interruptReason: row.interrupt_reason || null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
    finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
  }
}

/** 前台受理：只 INSERT，绝不等待执行。 */
export async function createTask({ ownerId, taskType, params = {}, traceId = null, message = '任务已下发给对应部门', maxAttempts = 2 } = {}) {
  if (!ownerId) throw new Error('createTask 缺少 ownerId（必须由身份守卫反查）')
  if (!taskType) throw new Error('createTask 缺少 taskType')
  const taskId = newTaskId()
  await pool.query(
    `INSERT INTO agent_tasks(task_id,owner_id,task_type,status,params_json,message,trace_id,max_attempts)
     VALUES($1,$2,$3,'pending',$4::jsonb,$5,$6,$7)`,
    [taskId, String(ownerId), String(taskType), JSON.stringify(params || {}), String(message), traceId, Math.max(1, Number(maxAttempts) || 2)],
  )
  return toPublic({ task_id: taskId, owner_id: ownerId, task_type: taskType, status: 'pending',
    params_json: params, message, trace_id: traceId, progress: 0, created_at: new Date() })
}

/** Worker 原子认领一条 pending；SKIP LOCKED 保证多 Worker 并发互不抢占。 */
export async function claimNext(workerId) {
  const { rows } = await pool.query(
    `UPDATE agent_tasks t
        SET status='processing', worker_id=$1, started_at=now(), updated_at=now(),
            heartbeat_at=now(), attempt_count=attempt_count+1,
            message='后台部门正在处理'
      WHERE t.id = (
        SELECT id FROM agent_tasks
         WHERE status='pending'
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
     RETURNING *`,
    [String(workerId || 'worker-1')],
  )
  return toPublic(rows[0])
}

export async function updateProgress(taskId, progress, message) {
  await pool.query(
    `UPDATE agent_tasks SET progress=$2, message=$3, updated_at=now(), heartbeat_at=now()
      WHERE task_id=$1 AND status='processing'`,
    [taskId, Math.max(0, Math.min(100, Number(progress) || 0)), String(message || '').slice(0, 300)],
  )
}

export async function markSuccess(taskId, { result = {}, resultPath = null, progress = 100, message = '任务完成' } = {}) {
  const { rows } = await pool.query(
    `UPDATE agent_tasks
        SET status='success', progress=$2, message=$3, result_json=$4::jsonb, result_path=$5,
            finished_at=now(), updated_at=now()
      WHERE task_id=$1
     RETURNING *`,
    [taskId, progress, String(message).slice(0, 300), JSON.stringify(result || {}), resultPath],
  )
  return toPublic(rows[0])
}

export async function markFailed(taskId, { code = 'TASK_FAILED', message = '任务失败', result = {} } = {}) {
  const { rows } = await pool.query(
    `UPDATE agent_tasks
        SET status='failed', message=$2, error_code=$3, error_message=$2,
            result_json=$4::jsonb, finished_at=now(), updated_at=now()
      WHERE task_id=$1
     RETURNING *`,
    [taskId, String(message).slice(0, 500), String(code).slice(0, 80), JSON.stringify(result || {})],
  )
  return toPublic(rows[0])
}

export async function getTask(ownerId, taskId) {
  const { rows } = await pool.query(
    `SELECT * FROM agent_tasks WHERE task_id=$1 AND owner_id=$2 LIMIT 1`,
    [taskId, String(ownerId)],
  )
  return toPublic(rows[0])
}

/** Worker 内部按 taskId 取（不带 owner 校验），仅限服务端可信调用。 */
export async function getTaskInternal(taskId) {
  const { rows } = await pool.query(`SELECT * FROM agent_tasks WHERE task_id=$1 LIMIT 1`, [taskId])
  return toPublic(rows[0])
}

export async function listTasks(ownerId, { limit = 30, status = '' } = {}) {
  const n = Math.max(1, Math.min(100, Number(limit) || 30))
  const sql = status
    ? `SELECT * FROM agent_tasks WHERE owner_id=$1 AND status=$2 ORDER BY created_at DESC LIMIT $3`
    : `SELECT * FROM agent_tasks WHERE owner_id=$1 ORDER BY created_at DESC LIMIT $2`
  const args = status ? [String(ownerId), String(status), n] : [String(ownerId), n]
  const { rows } = await pool.query(sql, args)
  return rows.map(toPublic)
}

export async function listPendingIds(limit = 20) {
  const { rows } = await pool.query(
    `SELECT task_id FROM agent_tasks WHERE status='pending' ORDER BY created_at ASC LIMIT $1`,
    [Math.max(1, Math.min(100, Number(limit) || 20))],
  )
  return rows.map((r) => r.task_id)
}

function pidAlive(pid) {
  try { process.kill(Number(pid), 0); return true }
  catch (e) { return e?.code === 'EPERM' }
}

/** 清理同机上 PID 已不存在的 Worker（kill -9 后立即重启的关键） */
export async function pruneDeadWorkers(host) {
  const { rows } = await pool.query(
    `SELECT worker_id, pid FROM agent_worker_heartbeats WHERE host=$1`,
    [String(host || '')],
  )
  const dead = rows.filter((r) => r.pid && !pidAlive(r.pid)).map((r) => r.worker_id)
  if (dead.length) {
    await pool.query(`DELETE FROM agent_worker_heartbeats WHERE worker_id = ANY($1::text[])`, [dead])
  }
  return dead.length
}

/** Worker 注册（重启后据此区分死进程与活工作者） */
export async function registerWorker(workerId, { host = '', pid = null } = {}) {
  await pool.query(
    `INSERT INTO agent_worker_heartbeats(worker_id,host,pid,last_seen)
     VALUES($1,$2,$3,now())
     ON CONFLICT (worker_id) DO UPDATE
       SET host=EXCLUDED.host, pid=EXCLUDED.pid, last_seen=now()`,
    [String(workerId), String(host || ''), pid ? Number(pid) : null],
  )
}

/** Worker 心跳：同时刷新自身与名下 processing 任务的心跳 */
export async function heartbeatWorker(workerId) {
  try {
    await pool.query(`UPDATE agent_worker_heartbeats SET last_seen=now() WHERE worker_id=$1`, [String(workerId)])
    await pool.query(
      `UPDATE agent_tasks SET heartbeat_at=now() WHERE worker_id=$1 AND status='processing'`,
      [String(workerId)],
    )
  } catch { /* 心跳失败不阻断任务 */ }
}

/**
 * ★ 重启恢复（M1 核心）：
 *   processing 且 worker 已不在存活表（或心跳过期）→
 *     attempt_count < max_attempts：退回 pending 自动重跑
 *     否则：标记 failed + WORKER_INTERRUPTED + interrupt_reason
 *   pending 任务保持原样，Worker 启动后会继续认领。
 * @param {{staleMs?:number}} opts
 */
export async function recoverInterrupted({ staleMs = 30000 } = {}) {
  const grace = Math.max(1000, Number(staleMs) || 30000)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT t.task_id, t.attempt_count, COALESCE(t.max_attempts, 2) AS max_attempts
         FROM agent_tasks t
        WHERE t.status='processing'
          AND (
            t.worker_id IS NULL
            OR t.worker_id NOT IN (
              SELECT worker_id FROM agent_worker_heartbeats
               WHERE last_seen > now() - ($1::int * interval '1 millisecond')
            )
          )
        FOR UPDATE SKIP LOCKED`,
      [grace],
    )
    let requeued = 0
    let interrupted = 0
    for (const r of rows) {
      if (Number(r.attempt_count) >= Number(r.max_attempts)) {
        await client.query(
          `UPDATE agent_tasks
              SET status='failed', error_code='WORKER_INTERRUPTED',
                  error_message='服务进程被强制终止，任务中断且已达最大重试次数',
                  message='服务重启导致任务中断，已超过最大重试次数',
                  interrupted_at=now(), interrupt_reason='worker_killed_or_restart',
                  finished_at=now(), updated_at=now()
            WHERE task_id=$1`,
          [r.task_id],
        )
        interrupted += 1
      } else {
        await client.query(
          `UPDATE agent_tasks
              SET status='pending', worker_id=NULL, started_at=NULL, heartbeat_at=NULL,
                  message=$2, updated_at=now()
            WHERE task_id=$1`,
          [r.task_id, `服务重启，任务已自动重新入队（第 ${Number(r.attempt_count) + 1} 次执行）`],
        )
        requeued += 1
      }
    }
    await client.query('COMMIT')
    return { requeued, interrupted, total: rows.length }
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* ignore */ }
    throw e
  } finally {
    client.release()
  }
}

/** 最近的中断任务（供看板/报告） */
export async function listInterrupted({ limit = 20 } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM agent_tasks
      WHERE error_code='WORKER_INTERRUPTED'
      ORDER BY interrupted_at DESC NULLS LAST
      LIMIT $1`,
    [Math.max(1, Math.min(100, Number(limit) || 20))],
  )
  return rows.map(toPublic)
}

/** 进程崩溃后的自愈：超时 processing 退回 pending，避免任务永久卡死。 */
export async function recoverStale(staleMs = 15 * 60 * 1000) {
  const { rowCount } = await pool.query(
    `UPDATE agent_tasks
        SET status='pending', worker_id=NULL, message='任务已下发给对应部门', updated_at=now()
      WHERE status='processing' AND started_at < now() - ($1 * interval '1 millisecond')`,
    [Number(staleMs) || 15 * 60 * 1000],
  )
  return rowCount || 0
}

/** 质量闸门通过后沉淀黄金语料；不通过绝不入库。 */
export async function saveDataAsset({ ownerId, taskId, kind, payload, sourceHash = null, qualityScore = 0, audit = {} } = {}) {
  if (!ownerId || !taskId || !kind || qualityScore < 0.6) return null
  try {
    const { rows } = await pool.query(
      `INSERT INTO agent_data_assets(owner_id,task_id,kind,payload,source_hash,quality_score,audit_json)
       VALUES($1,$2,$3,$4::jsonb,$5,$6,$7::jsonb)
       ON CONFLICT (task_id, kind) DO UPDATE SET
         payload=EXCLUDED.payload, quality_score=EXCLUDED.quality_score,
         audit_json=EXCLUDED.audit_json, created_at=now()
       RETURNING id`,
      [String(ownerId), String(taskId), String(kind), JSON.stringify(payload || {}), sourceHash, Number(qualityScore) || 0, JSON.stringify(audit || {})],
    )
    return rows[0]?.id || null
  } catch (e) {
    console.warn('[agent-task] 语料入库失败（不阻断主任务）:', e.message)
    return null
  }
}

export async function health() {
  try {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM agent_tasks`)
    return { ok: true, tasks: rows[0]?.n || 0 }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

export default {
  TASK_STATUS, TASK_TYPES, createTask, claimNext, updateProgress, markSuccess, markFailed,
  getTask, getTaskInternal, listTasks, listPendingIds, recoverStale, saveDataAsset, health,
  registerWorker, heartbeatWorker, recoverInterrupted, listInterrupted, pruneDeadWorkers,
}
