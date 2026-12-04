import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import SiteFooter from '../../components/layout/SiteFooter'
import { getCopyrightText } from '../../config/compliance'

/**
 * 合规页共享布局 —— 深色 UI，与全站风格一致
 */
export default function LegalLayout({
  title,
  updatedAt,
  children,
}: {
  title: string
  updatedAt: string
  children: ReactNode
}) {
  return (
    <div className="flex min-h-screen flex-col bg-[#F5F7FA] text-[#1D2129]">
      <header className="border-b border-[#1D2129]/[0.06] px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-3xl">
          <Link to="/" className="text-xs text-[#4E5969] transition hover:text-[#1D2129]">
            ← 返回首页
          </Link>
          <h1 className="mt-3 text-xl font-semibold sm:text-2xl">{title}</h1>
          <p className="mt-1 text-xs text-[#4E5969]">更新日期：{updatedAt} · {getCopyrightText()}</p>
        </div>
      </header>

      <main className="flex-1 px-4 py-8 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-6 text-sm leading-7 text-[#4E5969]">
          {children}
        </div>
      </main>

      <SiteFooter />
    </div>
  )
}

/** 章节标题 */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[#1D2129]/[0.06] bg-[#FFFFFF] p-5">
      <h2 className="mb-2 text-base font-medium text-[#1D2129]">{title}</h2>
      <div className="space-y-2">{children}</div>
    </section>
  )
}

/** 条目列表 */
export function LegalList({ items }: { items: string[] }) {
  return (
    <ol className="list-decimal space-y-1 pl-5 marker:text-[#165DFF]">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ol>
  )
}
