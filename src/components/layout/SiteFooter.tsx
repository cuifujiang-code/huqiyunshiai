import { Link } from 'react-router-dom'
import { ICP_LOOKUP_URL, POLICE_LOOKUP_URL, ICP_NUMBER, POLICE_NUMBER, getCopyrightText, SITE_NAME } from '../../config/compliance'

/**
 * 全站页脚 —— 备案公示 + 协议入口
 *
 * ⚠️ 备案号在 `src/config/compliance.ts` 统一维护，
 *    拿到真实号码后只改那一个文件即可。
 */
export default function SiteFooter() {
  return (
    <footer className="border-t border-[#1D2129]/[0.06] bg-[#F5F7FA] px-4 py-6 text-center text-xs text-[#4E5969] sm:px-6">
      <div className="mx-auto max-w-5xl flex flex-col items-center gap-2">
        {/* 备案公示 */}
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          {ICP_NUMBER ? (
            <a
              href={ICP_LOOKUP_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="transition hover:text-[#1D2129]"
              title="点击查询 ICP 备案信息"
            >
              {ICP_NUMBER}
            </a>
          ) : (
            <span title="ICP 备案中，备案完成后将展示备案号" className="text-[#86909C]">
              ICP 备案中
            </span>
          )}
          <span className="text-[#4E5969]">|</span>
          {POLICE_NUMBER ? (
            <a
              href={POLICE_LOOKUP_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="transition hover:text-[#1D2129]"
              title="点击查询公安网安备案信息"
            >
              {POLICE_NUMBER}
            </a>
          ) : (
            <span className="text-[#86909C]">公安网安备案中</span>
          )}
        </div>

        {/* 协议入口 */}
        <nav className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <Link to="/legal/user-agreement" className="transition hover:text-[#1D2129]">用户协议</Link>
          <span className="text-[#4E5969]">·</span>
          <Link to="/legal/privacy" className="transition hover:text-[#1D2129]">隐私政策</Link>
          <span className="text-[#4E5969]">·</span>
          <Link to="/legal/upload-disclaimer" className="transition hover:text-[#1D2129]">资源上传免责声明</Link>
        </nav>

        {/* 版权 */}
        <p className="text-[#86909C]">
          {getCopyrightText()} {SITE_NAME} · 本站资源由用户上传，仅供教学交流使用
        </p>
      </div>
    </footer>
  )
}
