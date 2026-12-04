/**
 * 内存版 pg —— 覆盖会员/额度/会员开通/支付到账链路（合规改造验证用）
 *
 * 模拟：BEGIN/COMMIT/ROLLBACK、FOR UPDATE 行锁、(user_id, ref_id) 唯一索引、
 *       ON CONFLICT DO NOTHING / DO UPDATE SET、payment_orders 状态机。
 * 仅用于测试；生产一律走真实本地 PostgreSQL。
 */
export class MockPoolV2 {
  constructor() {
    this.wallets = new Map()
    this.memberships = new Map()
    this.quotaLedger = []
    this.grants = []
    this.txns = []
    this.orders = new Map()
    this.locks = new Set()
    this.waiters = []
    this.pendingRefs = new Map()
  }

  _snapshot() {
    return {
      wallets: new Map(this.wallets),
      memberships: new Map(this.memberships),
      quotaLedger: [...this.quotaLedger],
      grants: [...this.grants],
      txns: [...this.txns],
      orders: new Map(this.orders),
    }
  }

  _commit(snapshot) {
    this.wallets = snapshot.wallets
    this.memberships = snapshot.memberships
    this.quotaLedger = snapshot.quotaLedger
    this.grants = snapshot.grants
    this.txns = snapshot.txns
    this.orders = snapshot.orders
  }

  async query(sql, params = []) {
    // 非事务查询直接作用于全局状态（与真实 pg 一致）
    return await this._exec(sql, params, this, null)
  }

  async connect() {
    const pool = this
    const state = { tx: false, pending: null, held: null, refs: [], resolvers: [] }
    return {
      async query(sql, params = []) {
        const s = String(sql).replace(/\s+/g, ' ').trim().toUpperCase()
        if (s.startsWith('BEGIN')) {
          state.tx = true
          state.pending = pool._snapshot()
          return { rows: [] }
        }
        if (s.startsWith('COMMIT')) {
          if (state.pending) pool._commit(state.pending)
          pool._endTx(state)
          return { rows: [] }
        }
        if (s.startsWith('ROLLBACK')) {
          pool._endTx(state)
          return { rows: [] }
        }
        // 行锁（同 key 串行等待）
        if (s.includes('FOR UPDATE')) {
          const key = s.includes('USER_MEMBERSHIPS') ? `member:${params[0]}`
            : s.includes('PAYMENT_ORDERS') ? `order:${params[0]}`
              : `wallet:${params[0]}`
          await pool._acquire(state, key)
          // 注意：不能重建事务快照，否则会丢掉 BEGIN 之后、加锁之前的写入
        }
        return await pool._exec(sql, params, state.pending || pool._snapshot(), state)
      },
      async release() {
        if (state.tx) pool._endTx(state)
      },
    }
  }

  async _acquire(state, key) {
    while (this.locks.has(key)) {
      await new Promise((resolve) => this.waiters.push(resolve))
    }
    this.locks.add(key)
    state.held = key
  }

  _endTx(state) {
    for (let i = 0; i < state.refs.length; i += 1) {
      const key = state.refs[i]
      if (this.pendingRefs.get(key) === state.resolvers[i].promise) {
        state.resolvers[i].resolve()
        this.pendingRefs.delete(key)
      }
    }
    state.refs = []
    state.resolvers = []
    if (state.held) {
      this.locks.delete(state.held)
      state.held = null
      const next = this.waiters.shift()
      if (next) next()
    }
    state.tx = false
    state.pending = null
  }

  async _exec(sql, params, snap, state) {
    const s = String(sql).replace(/\s+/g, ' ').trim().toUpperCase()
    const uid = String(params[0] ?? '')

    if (s.startsWith('CREATE TABLE') || s.startsWith('CREATE INDEX') || s.startsWith('COMMENT ON')) {
      return { rows: [] }
    }
    if (s.includes('TO_REGCLASS')) return { rows: [{ w: 'user_wallets', q: 'quota_transactions' }] }

    // ---------------- user_memberships ----------------
    if (s.startsWith('SELECT * FROM USER_MEMBERSHIPS')) {
      const row = snap.memberships.get(uid)
      return { rows: row ? [{ ...row }] : [] }
    }
    if (s.startsWith('INSERT INTO USER_MEMBERSHIPS')) {
      const base = {
        user_id: uid, membership_type: String(params[1] || 'free'), expires_at: null,
        subscription_start: null, per_use_diagnosis_credits: 0,
        has_used_free_diagnosis: false, exam_generations_used: 0,
        diagnosis_used: 0, last_usage_reset_month: null,
      }
      if (s.includes('DO UPDATE SET')) {
        const days = Number(params[2]) || 0
        const row = {
          ...base,
          expires_at: days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null,
          subscription_start: new Date().toISOString(),
          per_use_diagnosis_credits: Number(params[3]) || 0,
          last_usage_reset_month: String(params[4] || ''),
        }
        snap.memberships.set(uid, row)
        return { rows: [{ ...row }] }
      }
      if (!snap.memberships.has(uid)) snap.memberships.set(uid, base)
      return { rows: snap.memberships.has(uid) ? [{ ...snap.memberships.get(uid) }] : [] }
    }
    if (s.startsWith('UPDATE USER_MEMBERSHIPS')) {
      const row = snap.memberships.get(uid)
      if (!row) return { rows: [] }
      if (s.includes('HAS_USED_FREE_DIAGNOSIS = $7')) {
        Object.assign(row, {
          exam_generations_used: Number(params[1]) || 0,
          last_usage_reset_month: String(params[2] || ''),
          diagnosis_used: Number(params[3]) || 0,
          per_use_diagnosis_credits: Number(params[4]) || 0,
          membership_type: String(params[5] || 'free'),
          has_used_free_diagnosis: !!params[6],
        })
      } else if (s.includes('LAST_USAGE_RESET_MONTH = $2') && s.includes('EXAM_GENERATIONS_USED = 0')) {
        Object.assign(row, { exam_generations_used: 0, last_usage_reset_month: String(params[1]) })
      } else if (s.includes('EXAM_GENERATIONS_USED = $2') && s.includes('LAST_USAGE_RESET_MONTH = $3')) {
        Object.assign(row, { exam_generations_used: Number(params[1]), last_usage_reset_month: String(params[2]) })
      } else if (s.includes('PER_USE_DIAGNOSIS_CREDITS = $2')) {
        row.per_use_diagnosis_credits = Number(params[1])
        row.membership_type = Number(params[1]) > 0 ? 'student_per_use' : 'free'
      } else if (s.includes('DIAGNOSIS_USED = $2')) {
        row.diagnosis_used = Number(params[1])
      }
      return { rows: [{ ...row }] }
    }

    // ---------------- membership_quota_ledger ----------------
    if (s.startsWith('INSERT INTO MEMBERSHIP_QUOTA_LEDGER')) {
      const ref = String(params[2])
      const key = `${uid}:${ref}`
      // 模拟真实 PG：并发事务抢同一唯一键时，后者会等待前者提交后再判冲突
      if (this.pendingRefs.has(key)) await this.pendingRefs.get(key)
      const exists = (arr) => arr.some((x) => x.user_id === uid && x.ref_id === ref)
      if (exists(snap.quotaLedger) || exists(this.quotaLedger)) {
        // 只读事务提交不应覆盖其它事务已提交的数据
        if (state) state.pending = this._snapshot()
        return { rows: [] }
      }
      const row = { user_id: uid, kind: String(params[1]), delta: Number(params[3] ?? 1), ref_id: ref, meta: {} }
      snap.quotaLedger.push(row)
      if (state) {
        let resolve
        const promise = new Promise((r) => { resolve = r })
        this.pendingRefs.set(key, promise)
        state.refs.push(key)
        state.resolvers.push({ resolve, promise })
      }
      return { rows: [{ id: 'ql' + snap.quotaLedger.length }] }
    }
    if (s.startsWith('SELECT KIND, META FROM MEMBERSHIP_QUOTA_LEDGER')) {
      const ref = String(params[1])
      const found = snap.quotaLedger.find((x) => x.user_id === uid && x.ref_id === ref && x.delta === 1)
      return { rows: found ? [{ kind: found.kind, meta: found.meta }] : [] }
    }
    if (s.startsWith('UPDATE MEMBERSHIP_QUOTA_LEDGER')) {
      const ref = String(params[1])
      const found = snap.quotaLedger.find((x) => x.user_id === uid && x.ref_id === ref)
      if (!found) return { rows: [] }
      if (s.includes('META = $3')) found.meta = JSON.parse(String(params[2]))
      if (s.includes('KIND = $3')) found.kind = String(params[2])
      return { rows: [{ ...found }] }
    }

    // ---------------- membership_grants ----------------
    if (s.startsWith('INSERT INTO MEMBERSHIP_GRANTS')) {
      const ref = String(params[2])
      const exists = (arr) => arr.some((x) => x.user_id === uid && x.ref_id === ref)
      if (exists(snap.grants) || exists(this.grants)) return { rows: [] }
      snap.grants.push({ user_id: uid, plan_id: String(params[1]), ref_id: ref })
      return { rows: [{ id: 'g' + snap.grants.length }] }
    }

    // ---------------- wallet ----------------
    if (s.includes('FROM USER_WALLETS') && s.startsWith('SELECT')) {
      const row = snap.wallets.get(uid)
      return { rows: row ? [{ ...row }] : [] }
    }
    if (s.startsWith('INSERT INTO USER_WALLETS')) {
      if (!snap.wallets.has(uid)) {
        snap.wallets.set(uid, {
          user_id: uid, balance: Number(params[1]) || 0, total_earned: 0, total_spent: 0,
          membership_tier: 'free', membership_expires_at: null,
        })
      }
      return { rows: [] }
    }
    if (s.startsWith('UPDATE USER_WALLETS') && s.includes('MEMBERSHIP_TIER = $2')) {
      const row = snap.wallets.get(uid) || { user_id: uid, balance: 0 }
      row.membership_tier = String(params[1])
      row.membership_expires_at = Number(params[2]) > 0
        ? new Date(Date.now() + Number(params[2]) * 86400000).toISOString() : null
      snap.wallets.set(uid, row)
      return { rows: [{ ...row }] }
    }
    if (s.startsWith('UPDATE USER_WALLETS') && s.includes('BALANCE = BALANCE + $2')) {
      const row = snap.wallets.get(uid) || { user_id: uid, balance: 0, total_earned: 0, total_spent: 0 }
      row.balance += Number(params[1])
      row.total_earned += Number(params[1])
      snap.wallets.set(uid, row)
      return { rows: [{ balance: row.balance }] }
    }
    if (s.startsWith('UPDATE USER_WALLETS') && s.includes('BALANCE >= $2')) {
      const row = snap.wallets.get(uid)
      if (!row || row.balance < Number(params[1])) return { rows: [] }
      row.balance -= Number(params[1])
      row.total_spent += Number(params[1])
      return { rows: [{ balance: row.balance }] }
    }
    if (s.includes('FROM QUOTA_TRANSACTIONS') && s.startsWith('SELECT')) {
      const ref = String(params[1])
      const found = snap.txns.find((x) => x.user_id === uid && x.ref_id === ref && x.amount < 0)
      return { rows: found ? [{ amount: found.amount, balance_after: found.balance_after, action: found.action }] : [] }
    }
    if (s.startsWith('INSERT INTO QUOTA_TRANSACTIONS')) {
      const [userId, action, amount, balanceAfter, ref, note] = params
      if (ref && snap.txns.some((x) => x.user_id === userId && x.ref_id === ref)) return { rows: [] }
      snap.txns.push({ user_id: userId, action, amount: Number(amount), balance_after: Number(balanceAfter), ref_id: ref || '', note })
      return { rows: [{ id: 'tx' + snap.txns.length }] }
    }
    if (s.startsWith('SELECT BALANCE_AFTER FROM QUOTA_TRANSACTIONS')) {
      const ref = String(params[1])
      const found = snap.txns.find((x) => x.user_id === uid && x.ref_id === ref)
      return { rows: found ? [{ balance_after: found.balance_after }] : [] }
    }

    // ---------------- payment_orders ----------------
    if (s.startsWith('INSERT INTO PAYMENT_ORDERS')) {
      const orderNo = String(params[5])
      snap.orders.set(orderNo, {
        user_id: String(params[0]), plan_id: String(params[1]), role: String(params[2]),
        amount_cents: Number(params[3]), channel: String(params[4]), order_no: orderNo, status: 'pending',
      })
      return { rows: [] }
    }
    if (s.includes('FROM PAYMENT_ORDERS') && s.startsWith('SELECT')) {
      const order = snap.orders.get(String(params[0]))
      return { rows: order ? [{ ...order }] : [] }
    }
    if (s.startsWith('UPDATE PAYMENT_ORDERS')) {
      const order = snap.orders.get(String(params[0]))
      if (!order || order.status !== 'pending') return { rows: [] }
      order.status = 'paid'
      order.provider_trade_no = String(params[1] || '')
      order.paid_at = new Date().toISOString()
      return { rows: [{ ...order }] }
    }

    return { rows: [] }
  }

  // 测试辅助
  setWallet(uid, balance) {
    this.wallets.set(String(uid), {
      user_id: String(uid), balance, total_earned: 0, total_spent: 0,
      membership_tier: 'free', membership_expires_at: null,
    })
  }
  balanceOf(uid) { return this.wallets.get(String(uid))?.balance }
}
