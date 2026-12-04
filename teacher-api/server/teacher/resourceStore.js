/**
 * UGC 教研资源流转存储层（生态飞轮引擎）
 *
 * 设计原则：
 *   1. 分账原子性：买家扣费 + 作者入账(80%) + 双方流水 + 下载记录 + 下载数，
 *      全部在单条 DB 事务内完成，中途任何失败 ROLLBACK，绝不出现单边账。
 *   2. 防刷：作者不能下载自己的资源；同一用户同一资源 24h 内重复下载不重复扣分。
 *   3. 幂等：ref_id + buyer_id 唯一索引，重复点击/重试只会记一次账。
 *   4. 审核态：新上传默认 ai_reviewing（AI 初审），只有 approved 才对外可见/可下载。
 *       AI reject → rejected_by_ai；管理员一键驳回 → rejected + 全额退买家积分。
 *   5. 免责协议留痕：上传必须勾选版权承诺，勾选状态与时间落库。
 *   6. 双目录可移植：server/teacher/ 与 teacher-api/server/teacher/ 同一份代码。
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pg
try {
  pg = require('pg')
} catch {
  pg = require('../../teacher-api/node_modules/pg')
}
const { Pool } = pg
// 退款 / 学情奖励复用钱包层的幂等入账（按 download id 去重，重复驳回不会重复退）
const { creditCredits } = await import('./walletStore.js')

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 5,
})

const RES_TABLE = 'teacher_resources'
const DL_TABLE = 'resource_downloads'

/** 作者分账比例（平台抽成 = 1 - 此值） */
export const SELLER_SHARE_RATE = 0.8

let ready = null
/** 运行时自愈：表已由 041 迁移创建则跳过 DDL（避免 must be owner） */
export function ensureResourceTables() {
  if (!ready) {
    ready = (async () => {
      const exist = await pool.query(
        "SELECT to_regclass('public.teacher_resources') AS r, to_regclass('public.resource_downloads') AS d"
      )
      if (exist.rows[0]?.r && exist.rows[0]?.d) { await ensureAuditColumns(); return }
      await pool.query(`
        CREATE TABLE IF NOT EXISTS teacher_resources (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          uploader_id TEXT NOT NULL, title TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '', grade TEXT NOT NULL DEFAULT '',
          school TEXT NOT NULL DEFAULT '', tags TEXT[] NOT NULL DEFAULT '{}',
          file_type TEXT NOT NULL DEFAULT '', file_url TEXT NOT NULL DEFAULT '',
          file_size BIGINT NOT NULL DEFAULT 0, preview_url TEXT NOT NULL DEFAULT '',
          price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
          status TEXT NOT NULL DEFAULT 'pending', badge TEXT NOT NULL DEFAULT '',
          audit_status TEXT NOT NULL DEFAULT 'pending', audit_reason TEXT NOT NULL DEFAULT '',
          audit_model TEXT NOT NULL DEFAULT '',
          license_accepted BOOLEAN NOT NULL DEFAULT false, license_text TEXT NOT NULL DEFAULT '',
          license_accepted_at TIMESTAMPTZ,
          view_count INTEGER NOT NULL DEFAULT 0, download_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS resource_downloads (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          resource_id UUID NOT NULL REFERENCES teacher_resources(id) ON DELETE CASCADE,
          buyer_id TEXT NOT NULL, seller_id TEXT NOT NULL DEFAULT '',
          price INTEGER NOT NULL DEFAULT 0, seller_share INTEGER NOT NULL DEFAULT 0,
          platform_fee INTEGER NOT NULL DEFAULT 0, is_repeat BOOLEAN NOT NULL DEFAULT false,
          ref_id TEXT NOT NULL DEFAULT '', refunded BOOLEAN NOT NULL DEFAULT false,
          refunded_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      await pool.query('CREATE INDEX IF NOT EXISTS idx_resdl_ref ON resource_downloads (buyer_id, ref_id) WHERE ref_id <> \'\'')
      await pool.query('CREATE INDEX IF NOT EXISTS idx_resdl_buyer_res_time ON resource_downloads (buyer_id, resource_id, created_at DESC)')
      await ensureAuditColumns()
    })().catch((e) => { ready = null; throw e })
  }
  return ready
}

/**
 * 042 迁移列的自愈补丁。线上表属主是 postgres，teacherapi 角色可能无权 ALTER，
 * 因此失败只记日志（迁移 042 已由 postgres 执行），绝不影响主流程。
 */
let auditColumnsReady = false
async function ensureAuditColumns() {
  if (auditColumnsReady) return
  try {
    await pool.query(`
      ALTER TABLE public.teacher_resources
        ADD COLUMN IF NOT EXISTS audit_status TEXT NOT NULL DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS audit_reason TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS audit_model TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS license_accepted BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS license_text TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS license_accepted_at TIMESTAMPTZ
    `)
    await pool.query(`
      ALTER TABLE public.resource_downloads
        ADD COLUMN IF NOT EXISTS refunded BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ
    `)
    auditColumnsReady = true
  } catch (e) {
    // 权限不足属预期（迁移已执行），只打一次日志
    if (!auditColumnsReady) {
      console.warn('[resource] 042 列自愈跳过（以迁移为准）:', e.message)
      auditColumnsReady = true
    }
  }
}

function rowToResource(r) {
  if (!r) return null
  return {
    id: r.id,
    uploaderId: r.uploader_id,
    title: r.title,
    subject: r.subject || '',
    grade: r.grade || '',
    school: r.school || '',
    tags: Array.isArray(r.tags) ? r.tags : [],
    fileType: r.file_type || '',
    fileUrl: r.file_url || '',
    fileSize: Number(r.file_size || 0),
    previewUrl: r.preview_url || '',
    price: Number(r.price || 0),
    status: r.status || 'pending',
    badge: r.badge || '',
    auditStatus: r.audit_status || 'pending',
    auditReason: r.audit_reason || '',
    auditModel: r.audit_model || '',
    licenseAccepted: !!r.license_accepted,
    licenseText: r.license_text || '',
    licenseAcceptedAt: r.license_accepted_at || null,
    viewCount: Number(r.view_count || 0),
    downloadCount: Number(r.download_count || 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    // 关联展示字段（join profiles 时填充）
    uploaderName: r.uploader_name || '',
    uploaderSchool: r.uploader_school || '',
  }
}

/** 上传：默认 pending */
export async function createResource(input) {
  await ensureResourceTables()
  const title = String(input?.title || '').trim()
  if (!title) throw Object.assign(new Error('资源标题不能为空'), { status: 400 })
  const price = Math.trunc(Number(input?.price) || 0)
  if (price < 0 || price > 9999) throw Object.assign(new Error('积分定价需在 0~9999 之间'), { status: 400 })
  const tags = Array.isArray(input?.tags)
    ? input.tags.map(String).slice(0, 20)
    : []
  // 有文件（走 upload-file）默认进入 AI 初审；无文件的历史兼容入口仍走人工 pending
  const initialStatus = input.status === 'ai_reviewing' ? 'ai_reviewing' : 'pending'
  const licenseAccepted = input.licenseAccepted === true || input.licenseAccepted === 'true'
  if (input.requireLicense !== false && !licenseAccepted) {
    throw Object.assign(new Error('请先阅读并勾选版权免责协议'), { status: 400 })
  }
  const res = await pool.query(
    `INSERT INTO ${RES_TABLE}
       (uploader_id, title, subject, grade, school, tags, file_type, file_url, file_size, preview_url,
        price, badge, status, audit_status, license_accepted, license_text, license_accepted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      String(input.uploaderId || ''), title,
      String(input.subject || ''), String(input.grade || ''), String(input.school || ''),
      tags, String(input.fileType || ''), String(input.fileUrl || ''),
      Math.trunc(Number(input.fileSize) || 0), String(input.previewUrl || ''),
      price, String(input.badge || ''), initialStatus,
      initialStatus === 'ai_reviewing' ? 'processing' : 'pending',
      licenseAccepted, String(input.licenseText || ''),
      licenseAccepted ? new Date().toISOString() : null,
    ]
  )
  return rowToResource(res.rows[0])
}

/** 构建筛选 WHERE（参数化，防注入）。visibleOnly=true 时只看 approved */
function buildWhere(f = {}, visibleOnly = true) {
  const clauses = []
  const args = []
  if (visibleOnly) {
    clauses.push(`r.status = 'approved'`)
  } else if (f.status) {
    clauses.push(`r.status = $${args.length + 1}`)
    args.push(String(f.status))
  }
  if (f.subject) { clauses.push(`r.subject = $${args.length + 1}`); args.push(String(f.subject)) }
  if (f.grade) { clauses.push(`r.grade = $${args.length + 1}`); args.push(String(f.grade)) }
  if (f.school) { clauses.push(`r.school ILIKE $${args.length + 1}`); args.push(`%${String(f.school)}%`) }
  if (f.keyword) {
    const kw = `%${String(f.keyword)}%`
    clauses.push(`(r.title ILIKE $${args.length + 1} OR r.tags::text ILIKE $${args.length + 2} OR r.school ILIKE $${args.length + 3})`)
    args.push(kw, kw, kw)
  }
  if (f.hasAnswer === 'true') { clauses.push(`r.tags && ARRAY['含答案','含解析']`) }
  if (f.uploaderId) { clauses.push(`r.uploader_id = $${args.length + 1}`); args.push(String(f.uploaderId)) }
  return { where: clauses.length ? clauses.join(' AND ') : 'TRUE', args }
}

/** 公开列表：只返回 approved，按 sort 排序 */
export async function listResources(filters = {}) {
  await ensureResourceTables()
  const page = Math.max(1, Number(filters.page) || 1)
  const pageSize = Math.min(Math.max(Number(filters.pageSize) || 12, 1), 60)
  const { where, args } = buildWhere(filters, true)
  const sort = String(filters.sort || 'latest')
  const orderBy = sort === 'downloads' ? 'r.download_count DESC, r.created_at DESC'
    : sort === 'views' ? 'r.view_count DESC, r.created_at DESC'
    : 'r.created_at DESC'
  const countRes = await pool.query(
    `SELECT count(*)::int AS n FROM ${RES_TABLE} r WHERE ${where}`, args
  )
  const dataArgs = [...args, pageSize, (page - 1) * pageSize]
  const listRes = await pool.query(
    `SELECT r.*, p.display_name AS uploader_name, p.school AS uploader_school
       FROM ${RES_TABLE} r
       LEFT JOIN profiles p ON p.id::text = r.uploader_id
      WHERE ${where}
      ORDER BY ${orderBy}
      LIMIT $${dataArgs.length - 1} OFFSET $${dataArgs.length}`,
    dataArgs
  )
  return {
    items: listRes.rows.map(rowToResource),
    total: countRes.rows[0]?.n || 0,
    page, pageSize,
  }
}

/** 我的上传（含所有审核态） */
export async function listMyResources(uploaderId, status) {
  if (!uploaderId) throw new Error('缺少 uploaderId')
  await ensureResourceTables()
  const { where, args } = buildWhere({ uploaderId, status }, false)
  const res = await pool.query(
    `SELECT r.*, p.display_name AS uploader_name, p.school AS uploader_school
       FROM ${RES_TABLE} r
       LEFT JOIN profiles p ON p.id::text = r.uploader_id
      WHERE ${where}
      ORDER BY r.created_at DESC
      LIMIT 100`,
    args
  )
  return res.rows.map(rowToResource)
}

/** 详情 + 浏览量+1 */
export async function getResource(id) {
  await ensureResourceTables()
  const res = await pool.query(
    `UPDATE ${RES_TABLE} SET view_count = view_count + 1 WHERE id = $1 RETURNING *`, [String(id)]
  )
  if (!res.rows.length) return null
  const r = res.rows[0]
  if (r.status !== 'approved') return { ...rowToResource(r), _notPublic: true }
  return rowToResource(r)
}

/** 只读元数据（不增加浏览量）——供鉴权下载读取文件路径 */
export async function getResourceMeta(id) {
  await ensureResourceTables()
  const res = await pool.query(
    `SELECT * FROM ${RES_TABLE} WHERE id = $1`, [String(id)]
  )
  if (!res.rows.length) return null
  return rowToResource(res.rows[0])
}

/** 该买家是否曾真实下载过该资源（含重复下载记录）——用于换发下载凭证时防白嫖 */
export async function hasDownloaded(resourceId, buyerId) {
  if (!resourceId || !buyerId) return false
  await ensureResourceTables()
  const res = await pool.query(
    `SELECT 1 FROM ${DL_TABLE} WHERE resource_id = $1 AND buyer_id = $2 LIMIT 1`,
    [String(resourceId), String(buyerId)]
  )
  return res.rows.length > 0
}

/** 后台审核：一键通过 / 驳回 */
export async function reviewResource(id, status) {
  if (!['approved', 'rejected', 'pending', 'rejected_by_ai', 'ai_reviewing'].includes(status)) {
    throw Object.assign(new Error('无效的审核状态'), { status: 400 })
  }
  await ensureResourceTables()
  const res = await pool.query(
    `UPDATE ${RES_TABLE} SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
    [String(id), status]
  )
  if (!res.rows.length) throw Object.assign(new Error('资源不存在'), { status: 404 })
  return rowToResource(res.rows[0])
}

/**
 * AI 初审结果写回（状态 + 原因 + 标签 一次性原子更新）
 * status 不传时只更新审核元数据，不改变上架状态（用于人工审核中间态）。
 */
export async function updateResourceAudit(id, fields = {}) {
  await ensureResourceTables()
  const sets = []
  const args = []
  const put = (col, val) => { args.push(val); sets.push(`${col} = $${args.length}`) }
  if (fields.status !== undefined) put('status', String(fields.status))
  if (fields.auditStatus !== undefined) put('audit_status', String(fields.auditStatus))
  if (fields.auditReason !== undefined) put('audit_reason', String(fields.auditReason || '').slice(0, 500))
  if (fields.auditModel !== undefined) put('audit_model', String(fields.auditModel || '').slice(0, 80))
  if (fields.badge !== undefined) put('badge', String(fields.badge || ''))
  if (!sets.length) return await getResourceMeta(id)
  args.push(String(id))
  const res = await pool.query(
    `UPDATE ${RES_TABLE} SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${args.length} RETURNING *`,
    args
  )
  if (!res.rows.length) throw Object.assign(new Error('资源不存在'), { status: 404 })
  return rowToResource(res.rows[0])
}

/**
 * 管理员一键驳回：状态改 rejected + 全额退还所有曾付费买家的积分。
 * 退款用 creditCredits 的 ref_id 幂等键 `refund:<downloadId>`，
 * 配合 resource_downloads.refunded 原子占位，重复点击不会重复退。
 */
export async function rejectResourceWithRefund(id, reason = '') {
  if (!id) throw Object.assign(new Error('缺少资源 id'), { status: 400 })
  await ensureResourceTables()
  const upd = await pool.query(
    `UPDATE ${RES_TABLE}
        SET status = 'rejected', audit_status = 'manual', audit_reason = $2, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [String(id), String(reason || '管理员风控驳回').slice(0, 500)]
  )
  if (!upd.rows.length) throw Object.assign(new Error('资源不存在'), { status: 404 })

  // 原子占位：只允许退还一次（未退款 + 真实付费 + 非 24h 重复下载）
  const claimed = await pool.query(
    `UPDATE ${DL_TABLE}
        SET refunded = true, refunded_at = NOW()
      WHERE resource_id = $1 AND refunded = false AND price > 0 AND is_repeat = false
      RETURNING id, buyer_id, price, ref_id`,
    [String(id)]
  )
  let refundedCount = 0
  let refundedCredits = 0
  for (const d of claimed.rows) {
    try {
      const r = await creditCredits({
        userId: d.buyer_id,
        amount: Number(d.price),
        action: 'resource_refund',
        refId: `refund:${d.id}`,
        note: `资源《${upd.rows[0].title}》被管理员驳回 · 全额退还 ${Number(d.price)} 积分`,
      })
      if (r.ok) { refundedCount += 1; refundedCredits += Number(d.price) }
    } catch (e) {
      console.error('[resource] 退款失败（refund:' + d.id + '）:', e.message)
    }
  }
  return {
    resource: rowToResource(upd.rows[0]),
    refundedCount, refundedCredits,
  }
}

/** 管理端资源风控列表：含 pending / ai_reviewing / rejected 等全部状态 */
export async function listAdminResources(filters = {}) {
  await ensureResourceTables()
  const page = Math.max(1, Number(filters.page) || 1)
  const pageSize = Math.min(Math.max(Number(filters.pageSize) || 20, 1), 60)
  const f = buildWhere({ ...filters, status: filters.status }, false)
  const countRes = await pool.query(
    `SELECT count(*)::int AS n FROM ${RES_TABLE} r WHERE ${f.where}`, f.args
  )
  const args = [...f.args, pageSize, (page - 1) * pageSize]
  const res = await pool.query(
    `SELECT r.*, p.display_name AS uploader_name, p.school AS uploader_school
       FROM ${RES_TABLE} r
       LEFT JOIN profiles p ON p.id::text = r.uploader_id
      WHERE ${f.where}
      ORDER BY r.created_at DESC
      LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args
  )
  return { items: res.rows.map(rowToResource), total: countRes.rows[0]?.n || 0, page, pageSize }
}

/** 创作者数据面板：累计上传 / 累计被下载 / 总收益（作者分账积分） */
export async function creatorStats(uploaderId) {
  if (!uploaderId) throw new Error('缺少 uploaderId')
  await ensureResourceTables()
  const res = await pool.query(
    `SELECT
       count(*)::int AS upload_count,
       coalesce(sum(r.download_count),0)::int AS download_count
       FROM ${RES_TABLE} r WHERE r.uploader_id = $1`,
    [String(uploaderId)]
  )
  const earn = await pool.query(
    `SELECT coalesce(sum(d.seller_share),0)::int AS total_earned
       FROM ${DL_TABLE} d WHERE d.seller_id = $1 AND d.is_repeat = false`,
    [String(uploaderId)]
  )
  return {
    uploadCount: res.rows[0]?.upload_count || 0,
    downloadCount: res.rows[0]?.download_count || 0,
    totalEarned: earn.rows[0]?.total_earned || 0,
  }
}

/** 创作者收益流水（来自 resource_downloads） */
export async function creatorEarnings(uploaderId, limit = 50) {
  if (!uploaderId) throw new Error('缺少 uploaderId')
  await ensureResourceTables()
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200)
  const res = await pool.query(
    `SELECT d.id, d.price, d.seller_share, d.platform_fee, d.is_repeat, d.created_at, r.title
       FROM ${DL_TABLE} d
       JOIN ${RES_TABLE} r ON r.id = d.resource_id
      WHERE d.seller_id = $1
      ORDER BY d.created_at DESC
      LIMIT $2`,
    [String(uploaderId), n]
  )
  return res.rows.map((r) => ({
    id: r.id,
    title: r.title,
    price: Number(r.price),
    sellerShare: Number(r.seller_share),
    platformFee: Number(r.platform_fee),
    isRepeat: !!r.is_repeat,
    createdAt: r.created_at,
  }))
}

/**
 * 下载 + 分账（核心原子事务）
 * @returns {{ok, code?, duplicate?, free?, repeat?, price, sellerShare, platformFee, balance?, resource?, message?}}
 */
export async function downloadAndSettle({ resourceId, buyerId, refId = '' }) {
  if (!resourceId || !buyerId) throw Object.assign(new Error('缺少 resourceId 或 buyerId'), { status: 400 })
  await ensureResourceTables()
  const client = await pool.connect()
  const ref = String(refId || '')
  try {
    await client.query('BEGIN')

    // 1) 锁资源行，防并发超卖 / 状态竞态
    const rr = await client.query(
      `SELECT * FROM ${RES_TABLE} WHERE id = $1 FOR UPDATE`, [String(resourceId)]
    )
    if (!rr.rows.length) {
      await client.query('ROLLBACK')
      return { ok: false, code: 'NOT_FOUND', message: '资源不存在' }
    }
    const res0 = rr.rows[0]
    if (res0.status !== 'approved') {
      await client.query('ROLLBACK')
      return { ok: false, code: 'NOT_APPROVED', message: '资源尚未上架，暂不可下载' }
    }
    // 2) 作者禁下载自己的资料
    if (String(res0.uploader_id) === String(buyerId)) {
      await client.query('ROLLBACK')
      return { ok: false, code: 'OWN_RESOURCE', message: '不能下载自己上传的资源' }
    }

    // 3) ref 幂等：同一买家同一 ref 只记一次
    if (ref) {
      const dup = await client.query(
        `SELECT price, seller_share, platform_fee, is_repeat FROM ${DL_TABLE}
          WHERE buyer_id = $1 AND ref_id = $2 LIMIT 1`, [String(buyerId), ref]
      )
      if (dup.rows.length) {
        await client.query('COMMIT')
        return {
          ok: true, duplicate: true, free: Number(dup.rows[0].price) === 0,
          repeat: !!dup.rows[0].is_repeat,
          price: Number(dup.rows[0].price),
          sellerShare: Number(dup.rows[0].seller_share),
          platformFee: Number(dup.rows[0].platform_fee),
          resource: rowToResource(res0),
          message: '重复请求，已返回上次结果（未重复扣分）',
        }
      }
    }

    // 4) 24h 内重复下载检测：不扣分、不分账，仍记一条 is_repeat 记录
    const recent = await client.query(
      `SELECT id FROM ${DL_TABLE}
        WHERE resource_id = $1 AND buyer_id = $2
          AND created_at > NOW() - INTERVAL '24 hours'
        ORDER BY created_at DESC LIMIT 1`,
      [String(resourceId), String(buyerId)]
    )
    const isRepeat = recent.rows.length > 0
    const price = Number(res0.price || 0)
    const sellerShare = isRepeat || price === 0 ? 0 : Math.floor(price * SELLER_SHARE_RATE)
    const platformFee = isRepeat || price === 0 ? 0 : price - sellerShare
    let buyerBalance = null

    // 5) 扣买家积分（原子 CONDITIONAL UPDATE，余额不足直接失败）
    if (price > 0 && !isRepeat) {
      const up = await client.query(
        `UPDATE user_wallets
            SET balance = balance - $2, total_spent = total_spent + $2, updated_at = NOW()
          WHERE user_id = $1 AND balance >= $2
          RETURNING balance`,
        [String(buyerId), price]
      )
      if (!up.rows.length) {
        await client.query('ROLLBACK')
        const bal = await pool.query('SELECT balance FROM user_wallets WHERE user_id = $1', [String(buyerId)])
        return {
          ok: false, code: 'INSUFFICIENT_CREDITS', message: '积分不足，请先充值',
          balance: bal.rows[0] ? Number(bal.rows[0].balance) : 0,
          required: price,
        }
      }
      buyerBalance = Number(up.rows[0].balance)

      // 买家支出流水
      await client.query(
        `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
         VALUES ($1, 'resource_download', $2, $3, $4, $5)
         ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING`,
        [String(buyerId), -price, buyerBalance, ref ? `${ref}:pay` : '',
         `下载资源《${res0.title}》· 支付 ${price} 积分（作者分成 ${sellerShare} / 平台 ${platformFee}）`]
      )

      // 6) 作者入账（80%）—— 钱包不存在则 lazily 建
      if (sellerShare > 0) {
        const sellerId = String(res0.uploader_id)
        const setUp = await client.query(
          `UPDATE user_wallets
              SET balance = balance + $2, total_earned = total_earned + $2, updated_at = NOW()
            WHERE user_id = $1
            RETURNING balance`, [sellerId, sellerShare]
        )
        if (!setUp.rows.length) {
          await client.query(
            `INSERT INTO user_wallets (user_id, balance, total_earned, signup_bonus_granted)
             VALUES ($1, $2, $2, false)
             ON CONFLICT (user_id) DO UPDATE
               SET balance = user_wallets.balance + EXCLUDED.balance,
                   total_earned = user_wallets.total_earned + EXCLUDED.total_earned,
                   updated_at = NOW()`, [sellerId, sellerShare]
          )
        }
        // 作者收入流水
        await client.query(
          `INSERT INTO quota_transactions (user_id, action, amount, balance_after, ref_id, note)
           VALUES ($1, 'resource_earning', $2,
                   (SELECT balance FROM user_wallets WHERE user_id = $1), $3, $4)
           ON CONFLICT (user_id, ref_id) WHERE ref_id <> '' DO NOTHING`,
          [sellerId, sellerShare, ref ? `${ref}:earn` : '',
           `资源《${res0.title}》被下载 · 作者分成 +${sellerShare} 积分`]
        )
      }
    }

    // 7) 下载记录（防刷 + 对账）
    await client.query(
      `INSERT INTO ${DL_TABLE}
         (resource_id, buyer_id, seller_id, price, seller_share, platform_fee, is_repeat, ref_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (buyer_id, ref_id) WHERE ref_id <> '' DO NOTHING`,
      [String(resourceId), String(buyerId), String(res0.uploader_id),
       isRepeat ? 0 : price, sellerShare, platformFee, isRepeat, ref]
    )

    // 8) 下载数 +1
    await client.query(
      `UPDATE ${RES_TABLE} SET download_count = download_count + 1, updated_at = NOW() WHERE id = $1`,
      [String(resourceId)]
    )

    await client.query('COMMIT')
    return {
      ok: true, duplicate: false, free: price === 0, repeat: isRepeat,
      price: isRepeat ? 0 : price, sellerShare, platformFee,
      balance: buyerBalance,
      resource: { ...rowToResource(res0), fileUrl: res0.file_url },
      message: isRepeat ? '24 小时内重复下载，本次未扣分' : (price === 0 ? '免费资源，下载成功' : '下载成功，积分已扣除并分账'),
    }
  } catch (e) {
    try { await client.query('ROLLBACK') } catch { /* ignore */ }
    throw e
  } finally {
    client.release()
  }
}

export function isResourceConfigured() { return true }
