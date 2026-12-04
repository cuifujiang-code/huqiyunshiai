import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * 全局错误边界
 *
 * 没有它时，React 渲染异常会导致**整页白屏**，用户和排查者都看不到任何线索。
 * dev 模式显示完整错误栈，生产环境显示友好提示 + 重试按钮。
 */
export default class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null; info: string }
> {
  state = { error: null as Error | null, info: '' }

  static getDerivedStateFromError(error: Error) {
    return { error, info: '' }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ info: info.componentStack || '' })
    console.error('[ErrorBoundary]', error, info)
  }

  handleReset = () => {
    this.setState({ error: null, info: '' })
    window.location.reload()
  }

  render() {
    const { error, info } = this.state
    if (!error) return this.props.children

    const isDev = import.meta.env.DEV

    return (
      <div className="min-h-screen bg-white px-6 py-10 text-[#1D2129]">
        <div className="mx-auto max-w-3xl">
          <h1 className="text-xl font-semibold text-[#F53F3F]">页面出错了</h1>
          <p className="mt-2 text-sm text-[#4E5969]">
            这不是你的操作问题，是程序内部异常。可以点下面的按钮重试。
          </p>

          <div className="mt-6 rounded-lg border border-red-900/60 bg-red-950/30 p-4">
            <div className="text-sm font-medium text-[#F53F3F]">{error.message || String(error)}</div>
            {isDev && (
              <>
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-[#4E5969]">
                  {error.stack || '(无堆栈)'}
                </pre>
                {info && (
                  <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[#86909C]">
                    {info}
                  </pre>
                )}
              </>
            )}
          </div>

          <button
            type="button"
            onClick={this.handleReset}
            className="mt-6 rounded-lg border border-[#E5E6EB] bg-white px-4 py-2 text-sm text-[#1D2129] hover:bg-white"
          >
            重新加载页面
          </button>
        </div>
      </div>
    )
  }
}
