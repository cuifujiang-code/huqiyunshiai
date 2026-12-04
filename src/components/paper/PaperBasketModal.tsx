import type { PaperItem } from '../../types/paper'

interface Props {
  open: boolean
  items: PaperItem[]
  onClose: () => void
  onRemove: (id: string) => void
  onDownloadAll: () => void
}

export default function PaperBasketModal({ open, items, onClose, onRemove, onDownloadAll }: Props) {
  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md max-h-[80vh] overflow-hidden rounded-[12px] border border-[#1D2129]/[0.08] bg-[#FFFFFF] shadow-xl flex flex-col">
        <div className="flex items-center justify-between border-b border-[#1D2129]/[0.04] px-4 py-3">
          <h2 className="text-base font-medium text-[#1D2129]">资源篮 ({items.length})</h2>
          <button type="button" className="text-[#4E5969] hover:text-[#1D2129]" onClick={onClose}>×</button>
        </div>
        <ul className="flex-1 overflow-y-auto divide-y divide-[#1D2129]/[0.04]">
          {items.length === 0 ? (
            <li className="p-6 text-center text-sm text-[#4E5969]">暂无收藏试卷</li>
          ) : (
            items.map((p) => (
              <li key={p.id} className="flex items-center gap-2 px-4 py-3">
                <span className="flex-1 text-sm text-[#1D2129] truncate">{p.title}</span>
                <button type="button" className="text-xs text-[#F53F3F]/80 hover:text-[#F53F3F] shrink-0" onClick={() => onRemove(p.id)}>
                  移除
                </button>
              </li>
            ))
          )}
        </ul>
        {items.length > 0 && (
          <div className="border-t border-[#1D2129]/[0.04] p-4">
            <button type="button" className="w-full rounded bg-[#165DFF] py-2 text-sm font-medium text-white hover:bg-[#165DFF]" onClick={onDownloadAll}>
              批量下载
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
