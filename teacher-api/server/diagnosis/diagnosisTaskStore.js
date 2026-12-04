/**
 * server/diagnosis/diagnosisTaskStore.js —— 诊断任务存储
 *
 * 设计：
 *  - 任务元数据落在 diagnosis_tasks 表（复用已有的 created_at / updated_at / ocr_result）
 *  - 任务载荷（试卷文本、答题卡 base64、OCR 结果）落磁盘，避免把大 base64 塞进数据库
 *  - 存储根目录可用 DIAGNOSIS_STORAGE_ROOT 覆盖，默认 /var/teacher-api/storage/diagnosis
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

const STORAGE_ROOT = process.env.DIAGNOSIS_STORAGE_ROOT || '/var/teacher-api/storage/diagnosis'
const TASK_DIR = path.join(STORAGE_ROOT, 'tasks')

/** 内存态任务索引（重启后由 diagnosis_tasks 表的 ocr_result 恢复） */
const taskIndex = new Map()

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function taskFile(taskId) {
  return path.join(TASK_DIR, `${taskId}.json`)
}

export function createTaskId() {
  return 'diag_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex')
}

/** 落盘任务载荷 */
export function saveTaskPayload(taskId, payload) {
  ensureDir(TASK_DIR)
  const file = taskFile(taskId)
  fs.writeFileSync(file, JSON.stringify(payload), 'utf-8')
  taskIndex.set(taskId, { ...payload, taskId, updatedAt: Date.now() })
  return file
}

export function readTaskPayload(taskId) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(taskId || ''))) return null
  const cached = taskIndex.get(taskId)
  if (cached) return cached
  const file = taskFile(taskId)
  if (!fs.existsSync(file)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    taskIndex.set(taskId, parsed)
    return parsed
  } catch {
    return null
  }
}

export function updateTaskPayload(taskId, patch) {
  const current = readTaskPayload(taskId)
  if (!current) return null
  const next = { ...current, ...patch, taskId, updatedAt: Date.now() }
  ensureDir(TASK_DIR)
  fs.writeFileSync(taskFile(taskId), JSON.stringify(next), 'utf-8')
  taskIndex.set(taskId, next)
  return next
}

export function deleteTaskPayload(taskId) {
  taskIndex.delete(taskId)
  const file = taskFile(taskId)
  if (fs.existsSync(file)) {
    try { fs.unlinkSync(file) } catch { /* ignore */ }
  }
}

/** 列出任务（用于诊断历史回溯） */
export function listTaskIds(limit = 50) {
  ensureDir(TASK_DIR)
  return fs
    .readdirSync(TASK_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .slice(0, limit)
}
