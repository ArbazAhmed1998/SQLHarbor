import { Component, type ReactNode } from 'react'

/** A friendly page instead of a blank window when the interface crashes. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error): void {
    window.api.logError(`render: ${error.stack ?? error.message}`)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="empty big" style={{ flexDirection: 'column', gap: 12, textAlign: 'center' }}>
        <b>Something went wrong in SQLHarbor.</b>
        <span className="muted">{error.message}</span>
        <span>
          <button className="primary" onClick={() => location.reload()}>
            Reload
          </button>{' '}
          <button onClick={() => window.api.openLogs()}>Open Logs Folder</button>
        </span>
        <span className="muted">Your saved connections and query tabs are kept.</span>
      </div>
    )
  }
}
