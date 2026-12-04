import { useEffect, useState } from 'react'
import type { ConnConfig } from '../../../shared/types'
import { Icon } from './Icon'

const TIPS: [string, string][] = [
  ['F9', 'runs the current query; Ctrl+F9 the selection, Shift+F9 everything'],
  ['Double-click', 'a table or column in the Object Browser to paste its name in the editor'],
  ['Ctrl+Shift+E', 'exports a result as CSV, Excel, JSON, SQL and more'],
  ['History tab', 'keeps every statement you ran; double-click one to reuse it'],
  ['Help > Keyboard Shortcuts', 'lists them all (the familiar SQLyog keys work)']
]

interface Props {
  /** the last session is still being restored */
  starting: boolean
  /** changes when the Connect dialog opens or closes, so the saved list is read again */
  refresh: unknown
  onNew: () => void
  onOpenSaved: (id: string) => void
  onImportSqlyog: () => void
}

/** Shown while no connection is open: how to start, the saved connections, and a few tips. */
export function Welcome(p: Props): React.JSX.Element {
  const [saved, setSaved] = useState<ConnConfig[]>([])
  useEffect(() => {
    window.api
      .listConnections()
      .then(setSaved)
      .catch(() => setSaved([]))
  }, [p.refresh])

  if (p.starting) return <div className="empty big">Restoring the last session…</div>
  return (
    <div className="welcome">
      <div className="welcome-card">
        <h1>
          <Icon name="database" /> Welcome to SQLHarbor
        </h1>
        <p className="muted">
          A fast, keyboard-friendly client for MySQL and MariaDB. Free and open source, no telemetry,
          and your passwords stay encrypted on this computer.
        </p>
        <div className="welcome-actions">
          <button className="primary" onClick={p.onNew}>
            <Icon name="plus" /> New connection <kbd>Ctrl+M</kbd>
          </button>
          <button onClick={p.onImportSqlyog} title="Reads the sqlyog.ini file of SQLyog (passwords are not imported)">
            Import from SQLyog…
          </button>
        </div>
        {saved.length > 0 && (
          <section>
            <h2>Saved connections</h2>
            <div className="welcome-saved">
              {saved.map((c) => (
                <button key={c.id} onClick={() => p.onOpenSaved(c.id)} title="Open the connection dialog for this connection">
                  <span
                    className="welcome-dot"
                    style={{ background: c.color && c.color !== '#ffffff' ? c.color : undefined }}
                  />
                  <span className="welcome-name">{c.name}</span>
                  <span className="muted welcome-host">
                    {c.user}@{c.host}:{c.port}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
        <section>
          <h2>Good to know</h2>
          <ul className="welcome-tips">
            {TIPS.map(([k, t]) => (
              <li key={k}>
                <b>{k}</b> {t}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
