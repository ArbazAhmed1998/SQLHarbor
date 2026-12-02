import { useEffect, useState } from 'react'
import { CloseX } from './CloseX'

// All questions go through this single in-app modal: Electron has no window.prompt(), and native
// confirm()/alert() on Windows can leave the page unable to focus inputs afterwards.
type Mode = 'text' | 'confirm' | 'info'
type Request = {
  title: string
  value: string
  mode: Mode
  secret?: boolean
  resolve: (v: string | null) => void
}
let show: (r: Request) => void = () => {}

const open = (title: string, value: string, mode: Mode, secret = false): Promise<string | null> =>
  new Promise((resolve) => show({ title, value, mode, secret, resolve }))

/** Password prompt (masked); resolves to null on Cancel or an empty answer. */
// eslint-disable-next-line react-refresh/only-export-components
export function askPassword(title: string): Promise<string | null> {
  return open(title, '', 'text', true)
}

/** Text input; resolves to null on Cancel or an empty answer. */
// eslint-disable-next-line react-refresh/only-export-components
export function ask(title: string, value = ''): Promise<string | null> {
  return open(title, value, 'text')
}

/** OK / Cancel question. */
// eslint-disable-next-line react-refresh/only-export-components
export async function askConfirm(message: string): Promise<boolean> {
  return (await open(message, '', 'confirm')) !== null
}

/** Message with an OK button (errors, results). */
// eslint-disable-next-line react-refresh/only-export-components
export async function tell(message: string): Promise<void> {
  await open(message, '', 'info')
}

export function AskHost(): React.JSX.Element | null {
  const [req, setReq] = useState<Request | null>(null)
  const [value, setValue] = useState('')
  useEffect(() => {
    show = (r) => {
      // give focus back afterwards (e.g. to the Object Browser, so the next F2 / Del works)
      const before = document.activeElement as HTMLElement | null
      setReq({
        ...r,
        resolve: (v) => {
          r.resolve(v)
          setTimeout(() => before?.focus({ preventScroll: true }))
        }
      })
      setValue(r.value)
    }
  }, [])
  if (!req) return null
  const done = (ok: boolean): void => {
    req.resolve(!ok ? null : req.mode === 'text' ? value.trim() || null : 'ok')
    setReq(null)
  }
  return (
    <div className="modal-back top">
      <form
        className="modal ask"
        onSubmit={(e) => {
          e.preventDefault()
          done(true)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          done(false)
        }}
      >
        <CloseX onClick={() => done(false)} />
        <div className={req.mode === 'info' ? 'ask-message' : 'modal-title'}>{req.title}</div>
        {req.mode === 'text' && (
          <input
            autoFocus
            type={req.secret ? 'password' : 'text'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        )}
        <div className="modal-buttons">
          <span className="spacer" />
          <button className="primary" type="submit" autoFocus={req.mode !== 'text'}>
            OK
          </button>
          {req.mode !== 'info' && (
            <button type="button" onClick={() => done(false)}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
