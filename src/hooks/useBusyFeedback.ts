import { useEffect } from 'react'

/**
 * 全局操作反馈增强：
 * 当按钮进入 disabled 且文案处于「生成中 / 上传中 / 处理中 / 加载中」等状态时，
 * 自动附加旋转指示器；状态结束自动移除。避免逐页修改上百个按钮。
 */
const BUSY_TEXT = /(生成中|上传中|处理中|加载中|提交中|导入中|分析中|下载中|刷新中|搜索中|保存中|扣费中|正在)/

export function useBusyFeedback() {
  useEffect(() => {
    let scheduled = false
    const scan = () => {
      scheduled = false
      const buttons = document.querySelectorAll<HTMLButtonElement>('button')
      buttons.forEach((btn) => {
        const shouldBeBusy = btn.disabled && BUSY_TEXT.test(btn.textContent || '')
        if (shouldBeBusy && !btn.classList.contains('btn-busy')) btn.classList.add('btn-busy')
        if (!shouldBeBusy && btn.classList.contains('btn-busy')) btn.classList.remove('btn-busy')
      })
    }
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(scan)
    }
    scan()
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'class'] })
    return () => observer.disconnect()
  }, [])
}
