import pg from 'pg'

const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 10,
  idleTimeoutMillis: 30000,
})

// 合规：不再读取任何云端地址/密钥，固定返回本地标识
export function getSupabaseUrl() {
  return 'postgresql://127.0.0.1:5432/teacherapi'
}

export function getServiceRoleKey() {
  return 'local_pg_service_role'
}

export function isSupabaseAdminConfigured() {
  return true
}

/** 安全转义 PostgreSQL 标识符（表名/列名），防止 SQL 注入 */
function safeIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"'
}

// ---------------- 列类型自动发现 ----------------
const _columnTypeCache = new Map()

/** 查询表结构，缓存每列的 PG 类型（用于 jsonb / 数组列的正确序列化） */
async function discoverColumnTypes(tbl) {
  if (_columnTypeCache.has(tbl)) return _columnTypeCache.get(tbl)
  try {
    // 用 pg_attribute.format_type 拿到精确类型（text[] / jsonb / ARRAY 等）
    const res = await pool.query(
      `SELECT a.attname AS column_name,
              format_type(a.atttypid, a.atttypmod) AS col_type
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1
          AND a.attnum > 0 AND NOT a.attisdropped`,
      [tbl],
    )
    const map = {}
    for (const r of res.rows) map[r.column_name] = r.col_type
    _columnTypeCache.set(tbl, map)
    return map
  } catch (err) {
    _columnTypeCache.set(tbl, {})
    return {}
  }
}

/**
 * 把 JS 值转换为可直接传给 node-postgres 的参数。
 * - 数组 → PG 数组字面量 {a,b}（元素本身若是对象则先 JSON 化）
 * - 对象/普通对象 → JSON 字符串（供 jsonb 列使用）
 * - 其余原样
 */
function toPgValue(v, typeHint) {
  if (v === undefined || v === null) return null
  var t = String(typeHint || '').toLowerCase()
  var isJsonCol = t === 'json' || t === 'jsonb'
  // 数组列：'text[]' / 'ARRAY' / 'character varying[]'
  var isArrayCol = t.endsWith('[]') || t === 'array'
  if (Array.isArray(v)) {
    // jsonb 列里的数组 → JSON 字符串
    if (isJsonCol) return JSON.stringify(v)
    if (isArrayCol || !t) {
      if (v.length === 0) return '{}'
      const parts = v.map(function (item) {
        if (item === null || item === undefined) return 'NULL'
        if (typeof item === 'object') return JSON.stringify(item).replace(/"/g, '\\"')
        return String(item).replace(/([\\,{}])/g, '\\$1')
      })
      return '{' + parts.join(',') + '}'
    }
    return JSON.stringify(v)
  }
  if (typeof v === 'object') {
    // 对象：jsonb 列要 JSON；数组列元素对象也 JSON
    return JSON.stringify(v)
  }
  return v
}

/** Postgrest 风格 Query Builder（兼容 supabase-js API） */
class PostgrestBuilder {
  constructor(table, client, method) {
    this._tbl = table
    this._client = client
    this._method = method || 'select'
    this._inVals = []
    this._colTypes = {}   // { 列名: PG 类型 }，由 discoverColumnTypes 自动填充
    this._typesResolved = false
    this._sel = '*'
    this._wheres = []
    this._vals = []
    this._data = null
    this._orderCol = null
    this._orderAsc = true
    this._lim = null
    this._off = null
    this._single = false
    this._maybeSingle = false
    this._cols = null
    this._onConflict = null
    this._ignoreDuplicates = false
    this._orderCols = null
    this._countMode = null
    this._headOnly = false
  }

  /** 声明列的 PG 类型，用于区分 jsonb / 数组列的序列化方式 */
  setColumnTypes(map) {
    this._colTypes = map || {}
    return this
  }

  select(columns, opts) {
    // 写入类方法（insert/upsert/update/delete）后的 .select() 只声明返回列，
    // 绝不能覆盖 _method，否则 INSERT 会退化成 SELECT —— 导致数据静默不落库。
    if (this._method !== 'insert' && this._method !== 'upsert' &&
        this._method !== 'update' && this._method !== 'delete') {
      this._method = 'select'
    }
    this._sel = columns || '*'
    // supabase-js 的 select('*', { count: 'exact', head: true })
    if (opts && opts.count) this._countMode = opts.count
    if (opts && opts.head) this._headOnly = true
    return this
  }

  insert(data, _opts) {
    this._method = 'insert'
    this._data = Array.isArray(data) ? data : [data]
    this._cols = this._data.length > 0 ? Object.keys(this._data[0]) : []
    return this
  }

  /** upsert：按 onConflict 指定列做 INSERT ... ON CONFLICT (...) DO UPDATE */
  upsert(data, opts) {
    this._method = 'upsert'
    this._data = Array.isArray(data) ? data : [data]
    this._cols = this._data.length > 0 ? Object.keys(this._data[0]) : []
    this._onConflict = (opts && opts.onConflict) || null
    this._ignoreDuplicates = Boolean(opts && opts.ignoreDuplicates)
    return this
  }

  update(data, _opts) {
    this._method = 'update'
    this._data = data
    return this
  }

  delete(_opts) {
    this._method = 'delete'
    return this
  }

  eq(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' = ?', value: value })
    return this
  }

  neq(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' <> ?', value: value })
    return this
  }

  gt(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' > ?', value: value })
    return this
  }

  gte(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' >= ?', value: value })
    return this
  }

  lt(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' < ?', value: value })
    return this
  }

  lte(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' <= ?', value: value })
    return this
  }

  like(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' LIKE ?', value: value })
    return this
  }

  /** is(column, value) —— value 为 null 时用 IS NULL */
  is(column, value) {
    if (value === null || value === undefined) {
      this._wheres.push({ sql: safeIdent(column) + ' IS NULL', value: null, column: column })
    } else {
      this._wheres.push({ sql: safeIdent(column) + ' = ?', value: value, column: column })
    }
    return this
  }

  /** in(column, values) —— 数组 IN 查询 */
  in(column, values) {
    if (!Array.isArray(values) || values.length === 0) {
      this._wheres.push('FALSE')
      return this
    }
    this._wheres.push({
      sql: safeIdent(column) + ' IN (' + values.map(() => '?').join(', ') + ')',
      values: values.slice(),
      column: column,
    })
    return this
  }

  /** contains(column, value) —— 数组/JSONB 包含判断 */
  contains(column, value) {
    if (Array.isArray(value)) {
      this._wheres.push({
        sql: safeIdent(column) + ' @> ARRAY[' + value.map(() => '?').join(', ') + ']',
        values: value.slice(),
        column: column,
      })
    } else {
      this._wheres.push({
        sql: safeIdent(column) + ' @> ?::jsonb',
        value: value,
        jsonValue: true,
        column: column,
      })
    }
    return this
  }

  /** overlaps(column, value) —— 数组有交集 */
  overlaps(column, value) {
    this._wheres.push({
      sql: safeIdent(column) + ' && ARRAY[' + value.map(() => '?').join(', ') + ']',
      values: value.slice(),
      column: column,
    })
    return this
  }

  /** not(column, operator, value) —— 目前仅支持 operator = 'is'/'eq' */
  not(column, operator, value) {
    if (operator === 'is' && (value === null || value === undefined)) {
      this._wheres.push({ sql: safeIdent(column) + ' IS NOT NULL', value: null, column: column })
    } else {
      this._wheres.push({ sql: safeIdent(column) + ' <> ?', value: value, column: column })
    }
    return this
  }

  /** or(filters) —— filters 形如 'a.eq.1,b.eq.2'，转成 OR 条件 */
  or(filters) {
    const parts = String(filters).split(',').map(s => s.trim()).filter(Boolean)
    const ors = []
    const orVals = []
    for (const part of parts) {
      const seg = part.split('.')
      if (seg.length < 3) continue
      const col = seg[0]
      const op = seg[1]
      const rawVal = seg.slice(2).join('.')
      let val = rawVal
      if (rawVal === 'null') val = null
      else if (rawVal === 'true') val = true
      else if (rawVal === 'false') val = false
      else if (rawVal !== '' && !isNaN(Number(rawVal))) val = Number(rawVal)
      if (op === 'is') {
        ors.push(val === null ? safeIdent(col) + ' IS NULL' : safeIdent(col) + ' IS NOT NULL')
      } else {
        const sqlOp = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', ilike: 'ILIKE' }[op] || '='
        ors.push(safeIdent(col) + ' ' + sqlOp + ' ?')
        orVals.push(val)
      }
    }
    if (ors.length) {
      this._wheres.push({ sql: '(' + ors.join(' OR ') + ')', values: orVals, column: null })
    }
    return this
  }

  ilike(column, value) {
    this._wheres.push({ sql: safeIdent(column) + ' ILIKE ?', value: value, column: column })
    return this
  }

  order(column, opts) {
    // 支持 order('a', { ascending: false }) 与 order('a') / order('a.asc')
    if (Array.isArray(column)) {
      this._orderCols = column.map((c) => ({ col: c, asc: true }))
      return this
    }
    if (typeof column === 'string' && column.includes('.') && !opts) {
      const [col, dir] = column.split('.')
      this._orderCol = col
      this._orderAsc = dir.toLowerCase() !== 'desc'
      return this
    }
    this._orderCol = column
    if (opts && opts.ascending === false) {
      this._orderAsc = false
    }
    return this
  }

  limit(n) {
    this._lim = n
    return this
  }

  range(from, to) {
    this._off = from
    this._lim = to - from + 1
    return this
  }

  single() {
    this._single = true
    return this
  }

  maybeSingle() {
    this._maybeSingle = true
    return this
  }

  _build() {
    var sql = ''
    switch (this._method) {
      case 'select':
        sql = 'SELECT ' + (this._countMode === 'exact' ? 'count(*) OVER() AS __cnt, ' : '') +
              this._sel + ' FROM ' + safeIdent(this._tbl)
        break
      case 'insert': {
        if (!this._data || this._data.length === 0) {
          sql = 'INSERT INTO ' + safeIdent(this._tbl) + ' DEFAULT VALUES RETURNING *'
          break
        }
        var colNames = this._cols.map(function (c) { return safeIdent(c) })
        var placeholders = []
        var selfIns = this
        this._data.forEach(function (row, rowIdx) {
          var rowPlaceholders = []
          var keys = Object.keys(row)
          keys.forEach(function (col, colIdx) {
            var idx = rowIdx * keys.length + colIdx + 1
            var ct = String((selfIns._colTypes && selfIns._colTypes[col]) || '').toLowerCase()
            // jsonb 列必须显式标注类型，否则 PG 无法推断 $n 的类型
            rowPlaceholders.push((ct === 'json' || ct === 'jsonb') ? ('$' + idx + '::jsonb') : ('$' + idx))
          })
          placeholders.push('(' + rowPlaceholders.join(', ') + ')')
        })
        // Push all values in order
        var self = this
        this._data.forEach(function (row) {
          var keys = Object.keys(row)
          keys.forEach(function (col) {
            this._vals.push(toPgValue(row[col], self._colTypes[col]))
          }.bind(this))
        }.bind(this))
        sql = 'INSERT INTO ' + safeIdent(this._tbl) + ' (' + colNames.join(', ') + ') VALUES ' + placeholders.join(', ') + ' RETURNING *'
        break
      }
      case 'upsert': {
        if (!this._data || this._data.length === 0) {
          sql = 'INSERT INTO ' + safeIdent(this._tbl) + ' DEFAULT VALUES RETURNING *'
          break
        }
        var uCols = []
        this._data.forEach(function (row) {
          Object.keys(row).forEach(function (c) { if (uCols.indexOf(c) === -1) uCols.push(c) })
        })
        var uColNames = uCols.map(function (c) { return safeIdent(c) })
        var uPlaceholders = []
        this._data.forEach(function (row, rowIdx) {
          var rowPlaceholders = []
          uCols.forEach(function (col) {
            var idx = rowIdx * uCols.length + uCols.indexOf(col) + 1
            rowPlaceholders.push('$' + idx)
          })
          uPlaceholders.push('(' + rowPlaceholders.join(', ') + ')')
        })
        this._data.forEach(function (row) {
          uCols.forEach(function (col) {
            var v = row[col]
            if (v !== undefined && v !== null && typeof v === 'object') v = JSON.stringify(v)
            this._vals.push(v === undefined ? null : v)
          }.bind(this))
        }.bind(this))
        sql = 'INSERT INTO ' + safeIdent(this._tbl) + ' (' + uColNames.join(', ') + ') VALUES ' + uPlaceholders.join(', ')
        if (this._ignoreDuplicates) {
          sql += ' ON CONFLICT DO NOTHING'
        } else if (this._onConflict) {
          var conflictCols = String(this._onConflict).split(',').map(function (c) { return safeIdent(c.trim()) })
          sql += ' ON CONFLICT (' + conflictCols.join(', ') + ') DO UPDATE SET '
          var sets = []
          uCols.forEach(function (c) {
            if (conflictCols.indexOf(safeIdent(c)) !== -1) return
            sets.push(safeIdent(c) + ' = EXCLUDED.' + safeIdent(c))
          })
          if (sets.length === 0) {
            sql += 'DO NOTHING'
          } else {
            sql += sets.join(', ')
          }
        }
        sql += ' RETURNING *'
        break
      }
      case 'update': {
        if (!this._data) break
        var sets = []
        var keys = Object.keys(this._data)
        keys.forEach(function (col, idx) {
          this._vals.push(toPgValue(this._data[col], this._colTypes[col]))
          sets.push(safeIdent(col) + ' = $' + this._vals.length)
        }.bind(this))
        sql = 'UPDATE ' + safeIdent(this._tbl) + ' SET ' + sets.join(', ')
        break
      }
      case 'delete':
        sql = 'DELETE FROM ' + safeIdent(this._tbl)
        break
    }
    if (this._wheres.length > 0 && this._method !== 'insert') {
      // WHERE 片段延后编号：此时 SET 的值已经 push 完，编号自洽
      var whereSqls = []
      for (var wi = 0; wi < this._wheres.length; wi++) {
        var w = this._wheres[wi]
        if (typeof w === 'string') { whereSqls.push(w); continue }
        if (w.values && w.values.length) {
          var phs = []
          for (var vi = 0; vi < w.values.length; vi++) {
            this._vals.push(toPgValue(w.values[vi], this._colTypes[w.column]))
            phs.push('$' + this._vals.length)
          }
          var pi = 0
          whereSqls.push(w.sql.replace(/\?/g, function () { return phs[pi++] }))
        } else if (w.value === null && w.sql.indexOf('IS NULL') === -1 && w.sql.indexOf('IS NOT NULL') === -1) {
          whereSqls.push(w.sql)
        } else {
          var vv = w.jsonValue ? JSON.stringify(w.value) : toPgValue(w.value, this._colTypes[w.column])
          this._vals.push(vv)
          whereSqls.push(w.sql.replace('?', '$' + this._vals.length))
        }
      }
      sql += ' WHERE ' + whereSqls.join(' AND ')
    }
    if (this._orderCol) {
      sql += ' ORDER BY ' + safeIdent(this._orderCol) + ' ' + (this._orderAsc ? 'ASC' : 'DESC')
    }
    if (this._orderCols && this._orderCols.length) {
      sql += ' ORDER BY ' + this._orderCols.map(function (o) {
        return safeIdent(o.col) + ' ' + (o.asc ? 'ASC' : 'DESC')
      }).join(', ')
    }
    if (this._lim !== null) {
      this._vals.push(this._lim)
      sql += ' LIMIT $' + this._vals.length
    }
    if (this._off !== null && this._method !== 'insert') {
      this._vals.push(this._off)
      sql += ' OFFSET $' + this._vals.length
    }
    // RETURNING 必须位于 WHERE / ORDER BY / LIMIT 之后
    if (this._method === 'update' || this._method === 'delete') {
      sql += ' RETURNING *'
    }
    return sql
  }

  async _exec() {
    if (!this._typesResolved) {
      this._typesResolved = true
      try {
        this._colTypes = await discoverColumnTypes(this._tbl)
      } catch (_e) { /* 忽略：用默认序列化 */ }
    }
    var sql = this._build()
    if (!sql) {
      return { data: null, error: { message: 'Empty query built' } }
    }
    try {
      // head + count: 只取行数
      if (this._headOnly && this._countMode) {
        var cntSql = sql.replace(/^SELECT /i, 'SELECT count(*) OVER() AS __cnt, ')
        var cntRes = await (this._client || pool).query(cntSql, this._vals)
        var cnt = cntRes.rows.length ? parseInt(cntRes.rows[0].__cnt, 10) : 0
        return { data: null, error: null, count: cnt }
      }
      var result = await (this._client || pool).query(sql, this._vals)
      var countVal = null
      if (this._countMode === 'exact' && result.rows.length) {
        // 带 OVER() 时可直接读出总数
        if (result.rows[0] && result.rows[0].__cnt !== undefined) {
          countVal = parseInt(result.rows[0].__cnt, 10)
          result.rows.forEach(function (r) { delete r.__cnt })
        }
      }
      if (this._single) {
        if (result.rows.length === 0) {
          return { data: null, error: { message: 'No rows returned', code: 'PGRST116' }, count: countVal }
        }
        return { data: result.rows[0], error: null, count: countVal }
      }
      if (this._maybeSingle) {
        if (result.rows.length === 0) {
          return { data: null, error: null, count: countVal }
        }
        return { data: result.rows[0], error: null, count: countVal }
      }
      return { data: result.rows, error: null, count: countVal }
    } catch (err) {
      return { data: null, error: { message: String(err.message || err), code: err.code || 'UNKNOWN' } }
    }
  }
}

// 使 PostgrestBuilder 可被 await（thenable）
// 关键：永远 resolve（不 reject），匹配 supabase-js 行为——调用方通过 {data, error} 判断
PostgrestBuilder.prototype.then = function (resolve, _reject) {
  return this._exec().then(function (result) {
    if (result.error) {
      // 确保 error.message 是字符串，防止 [object Object]
      result.error.message = result.error.message || String(result.error)
    }
    resolve(result)
  }).catch(function (err) {
    // 框架级异常（如连接断开）→ 包装为 {data:null, error:{message}}
    resolve({ data: null, error: { message: String(err.message || err) } })
  })
}

class LocalSupabaseClient {
  from(table) {
    return new PostgrestBuilder(table, pool)
  }

  // Storage stub（本地 PG 模式不支持 Supabase Storage）
  get storage() {
    var self = this
    var emptyResult = { data: null, error: { message: 'Storage not available in local PG mode' } }
    return {
      getBucket: function () { return Promise.resolve(emptyResult) },
      createBucket: function () { return Promise.resolve({ data: { name: 'local' }, error: null }) },
      from: function () {
        return {
          upload: function () { return Promise.resolve({ data: null, error: null }) },
          getPublicUrl: function () {
            return { data: { publicUrl: '' } }
          },
        }
      },
    }
  }
}

var _client = null

export function createServiceRoleClient() {
  if (!_client) {
    console.log('[supabaseLocal] 使用本地 PostgreSQL (127.0.0.1:5432/teacherapi)')
    _client = new LocalSupabaseClient()
  }
  return _client
}

export function getSupabaseAdmin() {
  return createServiceRoleClient()
}

// Storage 相关 stub
export function isSupabaseStorageConfigured() {
  return false // 本地 PG 无 Storage
}

export function getBatchImagesBucket() {
  return 'batch-exam-images'
}

export function ensureBatchImagesBucket() {
  return Promise.reject(new Error('Storage not available in local PG mode'))
}

export function uploadBatchImage() {
  return Promise.reject(new Error('Storage not available in local PG mode'))
}

export function uploadQuestionImage() {
  return Promise.reject(new Error('Storage not available in local PG mode'))
}
