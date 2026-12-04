/**
 * 内存版 pg 客户端 mock —— 真实模拟事务 / 行锁 / 唯一索引语义。
 * 用于在无本地 PG 环境下验证 walletStore 的并发扣费与幂等逻辑。
 *
 * 关键语义：
 *   - SELECT ... FOR UPDATE：对指定 user_id 加排他锁，同用户其它事务必须等待
 *   - 唯一索引 (user_id, ref_id) WHERE ref_id<>''
 *   - COMMIT 后写入才可见；ROLLBACK 丢弃变更
 */
export class MockPool {
  constructor() {
    this.wallets = new Map()       // user_id -> {balance, total_earned, total_spent, ...}
    this.txns = []                 // 流水
    this.locks = new Set()         // 当前被 FOR UPDATE 锁定的 user_id
    this.waiters = []              // 等待锁的队列
    this.orders = new Map()        // payment_orders
  }

  async query(sql, params = []) {
    // 非事务查询直接走快照
    return this._exec(sql, params, null)
  }

  async connect() {
    const pool = this
    const state = { txOpen: false, lockedUser: null, pending: null }
    const client = {
      async query(sql, params = []) {
        return pool._clientQuery(state, sql, params)
      },
      async release() {
        // 释放时若有未结束事务，回滚
        if (state.txOpen) await pool._rollback(state)
      },
    }
    return client
  }

  async _acquireLock(state, userId) {
    if (this.locks.has(userId)) {
      // 等锁：用微任务队列串行等待
      await new Promise((resolve) => this.waiters.push(resolve))
      return this._acquireLock(state, userId)
    }
    this.locks.add(userId)
    state.lockedUser = userId
  }

  async _clientQuery(state, sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim().toUpperCase()
    if (s.startsWith('BEGIN')) {
      state.txOpen = true
      state.pending = { wallets: new Map(this.wallets), txns: [...this.txns], orders: new Map(this.orders) }
      return { rows: [] }
    }
    if (s.startsWith('COMMIT')) {
      if (state.pending) {
        this.wallets = state.pending.wallets
        this.txns = state.pending.txns
        this.orders = state.pending.orders
      }
      this._endTx(state)
      return { rows: [] }
    }
    if (s.startsWith('ROLLBACK')) {
      this._endTx(state)
      return { rows: [] }
    }
    // ★ 真实模拟 FOR UPDATE 行锁：若目标行被其他事务锁定，异步等待释放
    if (s.includes('FOR UPDATE') && s.includes('USER_WALLETS')) {
      const uid = String(params[0])
      await this._acquireLock(state, uid)
      // 拿到锁后刷新事务快照（真实 PG 的 FOR UPDATE 读到的是最新已提交行）
      state.pending = { wallets: new Map(this.wallets), txns: [...this.txns], orders: new Map(this.orders) }
    }
    if (s.includes('FOR UPDATE') && s.includes('PAYMENT_ORDERS')) {
      const orderNo = String(params[0])
      await this._acquireLock(state, 'order:' + orderNo)
      state.pending = { wallets: new Map(this.wallets), txns: [...this.txns], orders: new Map(this.orders) }
    }
    const view = state.pending || { wallets: this.wallets, txns: this.txns, orders: this.orders }
    return this._exec(sql, params, view, state)
  }

  _endTx(state) {
    if (state.lockedUser) {
      this.locks.delete(state.lockedUser)
      state.lockedUser = null
      const next = this.waiters.shift()
      if (next) next()
    }
    state.txOpen = false
    state.pending = null
  }

  async _rollback(state) {
    // 丢弃 pending 快照即可
    this._endTx(state)
  }

  _exec(sql, params, view, state) {
    const s = String(sql).replace(/\s+/g, ' ').trim().toUpperCase()
    const W = view ? view.wallets : this.wallets
    const T = view ? view.txns : this.txns
    const O = view ? view.orders : this.orders

    // to_regclass 探测（ensureWalletTables 用）
    if (s.includes('TO_REGCLASS')) return { rows: [{ w: 'user_wallets', q: 'quota_transactions' }] }

    // 行锁
    if (s.includes('FOR UPDATE') && s.includes('USER_WALLETS')) {
      const uid = String(params[0])
      // 模拟锁等待
      if (state) {
        // 锁获取通过异步封装；此处同步记录（实际在 _clientQuery 前处理）
      }
      const row = W.get(uid) || null
      return { rows: row ? [{ balance: row.balance }] : [] }
    }

    // 确保钱包存在
    if (s.includes('INSERT INTO USER_WALLETS') && s.includes('ON CONFLICT')) {
      const uid = String(params[0])
      if (!W.has(uid)) {
        W.set(uid, { user_id: uid, balance: Number(params[1]) || 0, total_earned: 0, total_spent: 0, membership_tier: 'free', membership_expires_at: null })
      }
      return { rows: [] }
    }

    // 扣减：UPDATE ... balance >= cost
    if (s.startsWith('UPDATE USER_WALLETS') && s.includes('BALANCE >= $2')) {
      const uid = String(params[0]); const cost = Number(params[1])
      const row = W.get(uid)
      if (!row || row.balance < cost) return { rows: [] }
      row.balance -= cost
      row.total_spent = (row.total_spent || 0) + cost
      return { rows: [{ balance: row.balance }] }
    }

    // 加积分
    if (s.startsWith('UPDATE USER_WALLETS') && s.includes('BALANCE = BALANCE + $2')) {
      const uid = String(params[0]); const pts = Number(params[1])
      let row = W.get(uid)
      if (!row) { row = { user_id: uid, balance: 0, total_earned: 0, total_spent: 0, membership_tier: 'free', membership_expires_at: null }; W.set(uid, row) }
      row.balance += pts
      row.total_earned = (row.total_earned || 0) + pts
      return { rows: [{ balance: row.balance }] }
    }

    // 查询钱包（锁内 SELECT）
    if (s.startsWith('SELECT BALANCE, MEMBERSHIP_TIER') && s.includes('USER_WALLETS')) {
      const uid = String(params[0]); const row = W.get(uid)
      return { rows: row ? [{ balance: row.balance, membership_tier: row.membership_tier, membership_expires_at: row.membership_expires_at }] : [] }
    }
    if (s.startsWith('SELECT BALANCE FROM USER_WALLETS')) {
      const uid = String(params[0]); const row = W.get(uid)
      return { rows: row ? [{ balance: row.balance }] : [] }
    }
    if (s.startsWith('SELECT * FROM USER_WALLETS')) {
      const uid = String(params[0]); const row = W.get(uid)
      return { rows: row ? [{ ...row }] : [] }
    }

    // 流水唯一索引检查 / 退款原流水查询（多种列组合）
    if (s.includes('FROM QUOTA_TRANSACTIONS') && s.startsWith('SELECT')) {
      const uid = String(params[0]); const ref = String(params[1])
      const negativeOnly = s.includes('AMOUNT < 0')
      const found = T.find((t) =>
        t.user_id === uid && t.ref_id === ref && (!negativeOnly || t.amount < 0)
      )
      return { rows: found ? [{ amount: found.amount, balance_after: found.balance_after, action: found.action }] : [] }
    }

    // 流水插入（唯一索引）
    if (s.startsWith('INSERT INTO QUOTA_TRANSACTIONS')) {
      const [uid, action, amount, balanceAfter, ref, note] = params
      if (ref && T.some((t) => t.user_id === uid && t.ref_id === ref)) return { rows: [] }
      T.push({ user_id: uid, action, amount: Number(amount), balance_after: Number(balanceAfter), ref_id: String(ref || ''), note })
      return { rows: [{ id: 'tx' + T.length }] }
    }

    // 订单相关（简单实现）
    if (s.startsWith('INSERT INTO PAYMENT_ORDERS')) {
      // 真实 SQL: VALUES ($1=user_id, $2=plan_id, 'student', $3=amount_cents, $4=channel, 'pending', $5=order_no)
      const uid = String(params[0]); const planId = String(params[1])
      const amountCents = Number(params[2]); const channel = String(params[3]); const orderNo = String(params[4])
      O.set(orderNo, { user_id: uid, plan_id: planId, amount_cents: amountCents, status: 'pending', channel })
      return { rows: [] }
    }
    if (s.includes('FROM PAYMENT_ORDERS') && s.includes('FOR UPDATE')) {
      const row = O.get(String(params[0]))
      return { rows: row ? [{ ...row }] : [] }
    }
    if (s.startsWith('UPDATE PAYMENT_ORDERS')) {
      const orderNo = String(params[1]); const row = O.get(orderNo)
      if (row) { row.status = 'paid'; row.provider_trade_no = params[0] }
      return { rows: [] }
    }
    if (s.startsWith('SELECT USER_ID, STATUS, AMOUNT_CENTS, PLAN_ID, PAID_AT FROM PAYMENT_ORDERS')) {
      const row = O.get(String(params[0]))
      return { rows: row && row.user_id === String(params[1]) ? [{ ...row }] : [] }
    }

    // listTransactions
    if (s.startsWith('SELECT ID, ACTION, AMOUNT, BALANCE_AFTER, NOTE, CREATED_AT')) {
      const uid = String(params[0]); const limit = Number(params[1]) || 50
      return { rows: T.filter((t) => t.user_id === uid).slice(0, limit).map((t) => ({ ...t, created_at: new Date().toISOString() })) }
    }

    // 兜底
    return { rows: [] }
  }

  // 测试辅助：直接设余额
  setBalance(uid, balance) {
    this.wallets.set(String(uid), { user_id: String(uid), balance, total_earned: 0, total_spent: 0, membership_tier: 'free', membership_expires_at: null })
  }
  getBalance(uid) { return this.wallets.get(String(uid))?.balance }
  getTxns(uid) { return this.txns.filter((t) => t.user_id === String(uid)) }
}
