/**
 * 家长端 · 独立注册 / 登录
 *
 * 手机号 + 验证码一体：先尝试登录，账号不存在则自动注册（role=parent）。
 * 验证码当前走 /api/auth/send-otp 的测试通道，接入短信后前端无需改动。
 */
import { useState } from 'react'

export default function ParentLoginPage() {
  const [phone, setPhone] = useState('')
  const [otp, setOtp] = useState('')
  const [sentCode, setSentCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [mode, setMode] = useState<'login' | 'register'>('login')

  const sendOtp = async () => {
    setErr('')
    if (!/^1\d{10}$/.test(phone)) { setErr('请输入 11 位手机号'); return }
    try {
      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone }),
      })
      const j = await res.json()
      const code = j?.data?.otp || ''
      setSentCode(code)
      if (code) setOtp(code)
    } catch (e: any) {
      setErr(e?.message || '验证码发送失败')
    }
  }

  const submit = async () => {
    setErr('')
    if (!/^1\d{10}$/.test(phone)) { setErr('请输入 11 位手机号'); return }
    if (!otp || otp.length < 6) { setErr('请输入 6 位验证码'); return }
    setLoading(true)
    try {
      const body = JSON.stringify({ phone, password: otp, role: 'parent' })
      // 先登录，失败再注册（验证码即密码）
      let res = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      })
      let j = await res.json().catch(() => ({}))
      if (!res.ok || j?.error) {
        res = await fetch('/api/auth/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        })
        j = await res.json().catch(() => ({}))
      }
      if (!res.ok || j?.error) throw new Error(j?.error?.message || '登录失败')

      const session = j?.data?.session
      if (!session?.access_token) throw new Error('登录返回异常')
      localStorage.setItem('huaqi.auth.token', session.access_token)
      localStorage.setItem('huaqi.auth.user', JSON.stringify(session.user))
      window.location.href = '/parent/roadmap'
    } catch (e: any) {
      setErr(e?.message || '登录失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f6f8fb] px-4">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-lg font-bold text-white">祺</div>
          <h1 className="mt-4 text-[20px] font-semibold text-slate-800">家长端</h1>
          <p className="mt-1 text-[12px] text-slate-500">登录后查看孩子的学涯路线图</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="mb-4 flex rounded-lg bg-slate-100 p-1">
            {(['login', 'register'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`flex-1 rounded-md py-1.5 text-[13px] transition ${
                  mode === m ? 'bg-white font-medium text-slate-800 shadow-sm' : 'text-slate-500'
                }`}
              >
                {m === 'login' ? '登录' : '注册'}
              </button>
            ))}
          </div>

          <label className="block">
            <span className="mb-1 block text-[12px] text-slate-600">手机号</span>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
              placeholder="请输入手机号"
              className="w-full rounded-md border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-blue-400"
            />
          </label>

          <label className="mt-3 block">
            <span className="mb-1 block text-[12px] text-slate-600">验证码</span>
            <div className="flex gap-2">
              <input
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6 位验证码"
                className="flex-1 rounded-md border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-blue-400"
              />
              <button
                onClick={sendOtp}
                className="shrink-0 rounded-md border border-blue-200 bg-blue-50 px-3 text-[12px] text-blue-700 hover:bg-blue-100"
              >
                获取验证码
              </button>
            </div>
          </label>

          {sentCode && (
            <p className="mt-2 rounded bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
              测试环境验证码：<span className="font-mono font-semibold">{sentCode}</span>（已自动填入）
            </p>
          )}

          {err && <p className="mt-3 rounded bg-red-50 px-2.5 py-2 text-[12px] text-red-700">{err}</p>}

          <button
            onClick={submit}
            disabled={loading}
            className="mt-4 w-full rounded-lg bg-blue-600 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? '处理中…' : mode === 'login' ? '登录' : '注册并登录'}
          </button>

          <p className="mt-3 text-center text-[11px] text-slate-400">
            首次使用将自动创建家长账号
          </p>
        </div>

        <p className="mt-4 text-center text-[11px] text-slate-400">
          华祺云师AI · 家长端数据仅本人可见
        </p>
      </div>
    </div>
  )
}
