/**
 * 全站统一空态：精美插画 + 明确引导。
 * 绝不让用户看到孤零零的「暂无数据」四个字。
 */
import type { ReactNode } from 'react'

type Variant = 'doc' | 'student' | 'chart' | 'search' | 'box'

const PATHS: Record<Variant, ReactNode> = {
  doc: (
    <>
      <rect x="30" y="16" width="78" height="84" rx="6" fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="2" />
      <rect x="44" y="8" width="78" height="84" rx="6" fill="#fff" stroke="#94a3b8" strokeWidth="2" />
      <rect x="56" y="28" width="44" height="6" rx="3" fill="#93c5fd" />
      <rect x="56" y="44" width="50" height="4" rx="2" fill="#e2e8f0" />
      <rect x="56" y="56" width="38" height="4" rx="2" fill="#e2e8f0" />
    </>
  ),
  student: (
    <>
      <circle cx="70" cy="48" r="22" fill="#dbeafe" />
      <circle cx="70" cy="42" r="8" fill="#93c5fd" />
      <path d="M48 74c4-14 40-14 44 0" fill="#93c5fd" />
      <circle cx="122" cy="72" r="18" fill="#dcfce7" />
      <path d="M114 72l6 6 10-11" fill="none" stroke="#16a34a" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  chart: (
    <>
      <rect x="24" y="18" width="122" height="80" rx="8" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
      <path d="M40 82h90" stroke="#94a3b8" strokeWidth="2" />
      <rect x="44" y="56" width="18" height="26" rx="3" fill="#bfdbfe" />
      <rect x="70" y="42" width="18" height="40" rx="3" fill="#93c5fd" />
      <rect x="96" y="62" width="18" height="20" rx="3" fill="#bfdbfe" />
    </>
  ),
  search: (
    <>
      <circle cx="70" cy="56" r="30" fill="#eff6ff" stroke="#bfdbfe" strokeWidth="2" />
      <circle cx="64" cy="50" r="16" fill="none" stroke="#3b82f6" strokeWidth="4" />
      <path d="M76 62l18 18" stroke="#3b82f6" strokeWidth="5" strokeLinecap="round" />
    </>
  ),
  box: (
    <>
      <path d="M30 46l60-24 60 24-60 24z" fill="#dbeafe" stroke="#93c5fd" strokeWidth="2" />
      <path d="M30 46v42l60 24V70z" fill="#eff6ff" stroke="#93c5fd" strokeWidth="2" />
      <path d="M150 46v42l-60 24V70z" fill="#f8fafc" stroke="#93c5fd" strokeWidth="2" />
    </>
  ),
}

export default function EmptyState({
  variant = 'doc',
  title,
  description,
  action,
}: {
  variant?: Variant
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white px-8 py-14 text-center">
      <svg viewBox="0 0 180 115" className="h-28 w-40" aria-hidden>{PATHS[variant]}</svg>
      <p className="mt-3 text-[15px] font-medium text-slate-700">{title}</p>
      {description && <p className="mt-1.5 max-w-[420px] text-xs leading-5 text-slate-500">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}
