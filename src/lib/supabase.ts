/**
 * src/lib/supabase.ts —— 本地后端适配层（替代 Supabase）
 *
 * 保留原有 API 形态，调用方（AuthContext / phoneAuth / adminApi 等）无需改动：
 *   supabase.auth.getSession()
 *   supabase.auth.onAuthStateChange(cb)
 *   supabase.auth.signInWithPassword({...})
 *   supabase.auth.signUp({...})
 *   supabase.auth.signOut()
 *   supabase.auth.verifyOtp({...})
 *   supabase.auth.signInWithOtp({...})
 *   supabase.auth.signInAnonymously()
 *   supabase.from('profiles').select().eq().maybeSingle()
 *   supabase.from('profiles').insert({...}).select().single()
 *   supabase.from('profiles').update({...}).eq().select().single()
 *
 * 全部请求发往自建腾讯云 API（默认同源 /api/auth/*）。
 */

export type UserRole = 'teacher' | 'student' | 'admin' | 'parent'

export interface Profile {
  id: string
  phone: string
  role: UserRole
  created_at: string
  /** 展示名/邮箱：本地兼容层与部分页面会读取，实际后端字段可能缺省 */
  name?: string
  email?: string
}

/** 与 @supabase/supabase-js 的 Session / User 形状对齐（前端已在用） */
export interface LocalUser {
  id: string
  aud: string
  role: string
  phone: string
  email: string
  app_metadata: { provider: string; providers: string[] }
  user_metadata: { role: UserRole; phone: string }
  created_at: string
}

export interface LocalSession {
  access_token: string
  token_type: string
  expires_in: number
  user: LocalUser
}

/** API 根地址：同源优先（境内化部署前后端同机），否则用环境变量 */
function apiRoot(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname
    const isLocalOrIp =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === 'api.huqiyunshiai.online' ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
    if (isLocalOrIp && window.location.origin) {
      return window.location.origin
    }
  }
  const env = import.meta.env.VITE_TEACHER_API_URL as string | undefined
  if (env && env.trim()) {
    return env.trim().replace(/\/+$/, '').replace(/\/api$/i, '')
  }
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin
  }
  return 'http://127.0.0.1:3001'
}

const TOKEN_KEY = 'huaqi.auth.token'
const USER_KEY = 'huaqi.auth.user'

function readToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

function writeToken(token: string, user: LocalUser | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user))
    else localStorage.removeItem(USER_KEY)
  } catch {
    /* ignore */
  }
}

function readUser(): LocalUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as LocalUser) : null
  } catch {
    return null
  }
}

type AuthEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED'
type AuthCallback = (event: AuthEvent, session: LocalSession | null) => void

const listeners = new Set<AuthCallback>()

function emit(event: AuthEvent, session: LocalSession | null) {
  listeners.forEach((cb) => {
    try {
      cb(event, session)
    } catch (e) {
      console.warn('[auth] 监听器异常', e)
    }
  })
}

async function callAuth(path: string, body?: Record<string, unknown>) {
  const res = await fetch(`${apiRoot()}/api/auth/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(readToken() ? { Authorization: `Bearer ${readToken()}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  if (!res.ok || json?.error) {
    const msg = json?.error?.message || `请求失败 (${res.status})`
    const err = new Error(msg) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return json?.data ?? null
}

function buildSession(user: LocalUser, token: string): LocalSession {
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: 60 * 60 * 24 * 30,
    user,
  }
}

/** 统一的 Profile 查询（走 /api/auth/me，返回的 user 就是 profiles 行） */
async function fetchProfileRow(userId: string) {
  const data = await callAuth('me')
  if (!data?.user || data.user.id !== userId) return null
  return data.user
}

// ---------------------------------------------------------------- auth

export const auth = {
  async getSession(): Promise<{ data: { session: LocalSession | null }; error: null }> {
    const token = readToken()
    if (!token) return { data: { session: null }, error: null }
    try {
      const data = await callAuth('session')
      if (!data?.session) {
        writeToken('', null)
        return { data: { session: null }, error: null }
      }
      writeToken(data.session.access_token, data.session.user)
      return { data: { session: data.session as LocalSession }, error: null }
    } catch {
      writeToken('', null)
      return { data: { session: null }, error: null }
    }
  },

  onAuthStateChange(cb: AuthCallback) {
    listeners.add(cb)
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            listeners.delete(cb)
          },
        },
      },
    }
  },

  async signInWithPassword(params: { phone?: string; email?: string; password: string }) {
    try {
      const data = await callAuth('login', {
        phone: params.phone,
        email: params.email,
        password: params.password,
      })
      const session = buildSession(data.user, data.session.access_token)
      writeToken(session.access_token, session.user)
      emit('SIGNED_IN', session)
      return { data: { user: data.user, session }, error: null }
    } catch (e: any) {
      return { data: { user: null, session: null }, error: { message: e.message } }
    }
  },

  async signUp(params: {
    phone?: string
    email?: string
    password?: string
    options?: { data?: { role?: UserRole; phone?: string } }
  }) {
    try {
      const data = await callAuth('register', {
        phone: params.phone,
        email: params.email,
        password: params.password,
        role: params.options?.data?.role || 'teacher',
      })
      const session = buildSession(data.user, data.session.access_token)
      writeToken(session.access_token, session.user)
      emit('SIGNED_IN', session)
      return { data: { user: data.user, session, welcomeBonus: data.welcomeBonus || 0 }, error: null }
    } catch (e: any) {
      const msg = e.message || ''
      const already = /已存在|already/i.test(msg)
      return {
        data: { user: null, session: null },
        error: { message: already ? 'User already registered' : msg },
      }
    }
  },

  async signInWithOtp(params: { phone?: string }) {
    try {
      const data = await callAuth('send-otp', { phone: params.phone })
      return { data: { otp: data?.otp }, error: null }
    } catch (e: any) {
      return { data: {}, error: { message: e.message } }
    }
  },

  async verifyOtp(params: { phone?: string; token?: string; otp?: string; type?: string }) {
    try {
      const code = params.token || params.otp || ''
      const data = await callAuth('verify-otp', { otp: code })
      if (!data?.verified) return { data: { session: null }, error: { message: '验证码不正确' } }
      const token = readToken()
      const user = readUser()
      if (token && user) {
        const session = buildSession(user, token)
        return { data: { session, user }, error: null }
      }
      return { data: { session: null }, error: null }
    } catch (e: any) {
      return { data: { session: null }, error: { message: e.message } }
    }
  },

  async signInAnonymously() {
    // 本地后端不提供匿名账号；用固定测试账号代替
    try {
      const data = await callAuth('login', { phone: '13000000000', password: 'huaqi2026' })
      const session = buildSession(data.user, data.session.access_token)
      writeToken(session.access_token, session.user)
      emit('SIGNED_IN', session)
      return { data: { user: data.user, session }, error: null }
    } catch (e: any) {
      return { data: { user: null, session: null }, error: { message: e.message } }
    }
  },

  async signOut() {
    try {
      await callAuth('signout', {})
    } catch {
      /* 忽略：本地清理更重要 */
    }
    writeToken('', null)
    emit('SIGNED_OUT', null)
    return { error: null }
  },
}

// ---------------------------------------------------------------- from()

type QueryResult<T> = { data: T | null; error: { message: string } | null }

/**
 * 查询构造器 —— 必须保持 supabase-js 的链式语义：
 *   supabase.from('t').select().eq('id', x).maybeSingle()
 *                ↑ eq() 要返回「可继续链式」的对象，而不是 Promise
 *                （返回 Promise 会导致 .maybeSingle is not a function，整页白屏）
 */
interface QueryBuilder extends PromiseLike<QueryResult<any>> {
  eq: (c: string, v: unknown) => QueryBuilder
  maybeSingle: () => Promise<QueryResult<any>>
  single: () => Promise<QueryResult<any>>
  select: (_cols?: string) => QueryBuilder
  limit: (n: number) => QueryBuilder
  order: (col: string, opts?: { ascending?: boolean }) => QueryBuilder
  // then 由 PromiseLike<QueryResult<any>> 继承而来，无需重复声明
  // （重复声明会形成 TS2502 自引用循环）
}

function tableApi(table: string) {
  const run = async (): Promise<QueryResult<any>> => {
    if (table !== 'profiles') {
      return { data: null, error: { message: `本地后端暂不支持表 ${table}` } }
    }
    try {
      const row = await fetchProfileRow(readUser()?.id || '')
      return { data: row, error: null }
    } catch (e: any) {
      return { data: null, error: { message: e.message } }
    }
  }

  /** 构造可链式的查询对象（thenable，直接 await 也能拿到结果） */
  const makeBuilder = (): QueryBuilder => {
    const builder: any = {
      eq: () => makeBuilder(),
      maybeSingle: () => run(),
      single: () => run(),
      select: () => makeBuilder(),
      limit: () => makeBuilder(),
      order: () => makeBuilder(),
      then: (onOk: any, onErr: any) => run().then(onOk, onErr),
      catch: (onErr: any) => run().catch(onErr),
      finally: (fn: any) => run().finally(fn),
    }
    return builder as QueryBuilder
  }

  const echoRow = (values: Record<string, unknown>) => {
    // profiles 由后端在登录时自动维护，这里回显写入值
    const user = readUser()
    return {
      id: user?.id || '',
      phone: String(values.phone || user?.phone || ''),
      role: (values.role as UserRole) || user?.user_metadata?.role || 'teacher',
      created_at: user?.created_at || new Date().toISOString(),
    }
  }

  return {
    select(_cols?: string): QueryBuilder {
      return makeBuilder()
    },

    /** insert/update 要支持 .select().single() 链式 */
    insert(values: Record<string, unknown>): any {
      const builder = makeBuilder()
      const row = echoRow(values)
      return {
        ...builder,
        select: () => ({
          single: async () => ({ data: row, error: null }),
          maybeSingle: async () => ({ data: row, error: null }),
          then: (onOk: any, onErr: any) => Promise.resolve({ data: row, error: null }).then(onOk, onErr),
        }),
        then: (onOk: any, onErr: any) => Promise.resolve({ data: row, error: null }).then(onOk, onErr),
      }
    },

    update(values: Record<string, unknown>): any {
      const builder = makeBuilder()
      const row = echoRow(values)
      return {
        ...builder,
        select: () => ({
          single: async () => ({ data: row, error: null }),
          maybeSingle: async () => ({ data: row, error: null }),
          then: (onOk: any, onErr: any) => Promise.resolve({ data: row, error: null }).then(onOk, onErr),
        }),
        then: (onOk: any, onErr: any) => Promise.resolve({ data: row, error: null }).then(onOk, onErr),
      }
    },

    delete(): any {
      const r: QueryResult<any> = { data: null, error: { message: '本地后端不支持删除' } }
      return {
        eq: () => makeBuilder(),
        then: (onOk: any, onErr: any) => Promise.resolve(r).then(onOk, onErr),
      }
    },
  }
}

export const supabase = {
  auth,
  from: (table: string) => tableApi(table),
  /** 兼容：部分代码可能直接用 supabase.storage */
  storage: {
    from: (_bucket: string) => ({
      upload: async () => ({ data: null, error: { message: '请使用后端上传接口' } }),
      getPublicUrl: (p: string) => ({ data: { publicUrl: p } }),
    }),
  },
}

/** 兼容旧代码的命名导出 */
export const isSupabaseConfigured = (): boolean => true

export default supabase

/** 兼容旧代码：从 '@supabase/supabase-js' 导入的类型改为从这里取 */
export type Session = LocalSession
export type User = LocalUser
