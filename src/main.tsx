import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './index.css'
import App from './App.tsx'
import { installAuthFetchPatch } from './lib/authFetchPatch'

// 后端全局鉴权只认 Bearer：统一给同源 /api/* 请求注入 token
installAuthFetchPatch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
