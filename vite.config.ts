import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        // 首屏只加载基础编辑器；MathLive(~3MB) 按需 chunk。
        // rolldown 只支持函数形式（对象形式会报 manualChunks is not a function）
        manualChunks(id: string) {
          if (id.includes('node_modules/mathlive')) return 'mathlive'
          if (id.includes('node_modules/katex')) return 'katex'
          if (id.includes('node_modules/@tiptap') || id.includes('node_modules/prosemirror')) return 'tiptap'
          return undefined
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': {
        // ⚠️ 必须用 127.0.0.1：localhost 在 Windows 上优先解析 IPv6 ::1，
        //    而后端只监听 IPv4 127.0.0.1 → 代理报 "upstream connect failed (10061)"
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        timeout: 600_000,
        proxyTimeout: 600_000,
      },
    },
  },
})
