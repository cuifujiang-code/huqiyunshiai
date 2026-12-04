/**
 * 全局 Bearer 注入（第二阶段 · 模块一）
 *
 * 后端已启用 globalIdentityGuard：所有涉及用户身份的接口只认 Bearer Token。
 * 项目里有 20+ 个 API 模块此前不带 Authorization，逐个改既容易漏也难维护，
 * 因此在应用入口统一 patch window.fetch：同源 /api/* 请求自动补上 token。
 *
 * 规则：
 *  - 已显式设置 Authorization 的请求不覆盖（钱包/资源模块自己已带）
 *  - 只处理同源 /api/ 路径，绝不给第三方域名加 token（防凭据泄露）
 *  - token 读取失败（隐私模式）时静默跳过，让服务端返回明确的 401
 */
export function installAuthFetchPatch(): void {
  const scope = window as typeof window & { __huaqiAuthFetchPatched?: boolean }
  if (scope.__huaqiAuthFetchPatched) return
  scope.__huaqiAuthFetchPatched = true

  const originalFetch = window.fetch.bind(window)

  window.fetch = function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    try {
      let url = ''
      if (typeof input === 'string') url = input
      else if (input instanceof URL) url = input.href
      else if (input && typeof (input as Request).url === 'string') url = (input as Request).url

      const isRelativeApi = /^\/api\//.test(url)
      let isKnownApiOrigin = false
      if (/^https?:\/\//.test(url)) {
        const parsed = new URL(url, window.location.href)
        const configuredBase = String(import.meta.env.VITE_TEACHER_API_URL || '').trim()
        let configuredOrigin = ''
        try { if (configuredBase) configuredOrigin = new URL(configuredBase, window.location.href).origin } catch { /* ignore */ }
        // 同源 /api/*，或显式配置的 teacher-api 域名 —— 绝不给第三方域名加 token
        isKnownApiOrigin = parsed.pathname.startsWith('/api/')
          && (parsed.origin === window.location.origin || parsed.origin === configuredOrigin)
      }

      if (isRelativeApi || isKnownApiOrigin) {
        const token = localStorage.getItem('huaqi.auth.token')
        if (token) {
          if (input instanceof Request) {
            const headers = new Headers(input.headers)
            if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
            return originalFetch(new Request(input, { headers }), init)
          }
          const headers = new Headers(init?.headers)
          if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
          return originalFetch(input, { ...init, headers })
        }
      }
    } catch {
      // localStorage 不可用 / URL 解析失败：不影响原请求，服务端会给出明确错误
    }
    return originalFetch(input, init)
  }
}
