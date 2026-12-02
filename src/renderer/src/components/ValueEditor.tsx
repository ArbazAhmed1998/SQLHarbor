import { useEffect, useState } from 'react'
import type { EditValue } from '../../../shared/types'
import { CloseX } from './CloseX'

interface Props {
  column: string
  type: string
  binary: boolean
  value: EditValue
  readOnly: boolean
  /** loads the full stored value (base64) when the grid only has a preview */
  fetchFull?: () => Promise<string | null>
  onApply: (v: EditValue) => void
  onClose: () => void
}

const MAGIC: [string, number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46]],
  ['image/webp', [0x52, 0x49, 0x46, 0x46]],
  ['image/bmp', [0x42, 0x4d]]
]

const fromBase64 = (b: string): Uint8Array => Uint8Array.from(atob(b), (c) => c.charCodeAt(0))
const toBase64 = (bytes: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const hexToBase64 = (hex: string): string =>
  toBase64(Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)))

/** Bytes the grid already holds in full (new values and short binaries shown as 0x…). */
function knownBytes(v: EditValue): string | null {
  if (v !== null && typeof v === 'object' && 'base64' in v) return v.base64
  if (v !== null && typeof v === 'object' && 'hex' in v) return hexToBase64(v.hex)
  if (typeof v === 'string' && /^0x[0-9a-f]*$/i.test(v)) return hexToBase64(v.slice(2))
  return null
}

function validJson(s: string): boolean {
  try {
    JSON.parse(s)
    return s.trim() !== ''
  } catch {
    return false
  }
}
const looksJson = (s: string): boolean => /^\s*[[{]/.test(s)

/** SQLyog's BLOB/TEXT viewer: full text editing, or binary preview / image / load / save. */
export function ValueEditor(p: Props): React.JSX.Element {
  const [text, setText] = useState(
    p.value === null || typeof p.value === 'object' ? '' : String(p.value)
  )
  const [isNull, setIsNull] = useState(p.value === null)
  // base64 of the binary value; null while it still has to be fetched from the server
  const [bytes, setBytes] = useState<string | null>(() => knownBytes(p.value))
  const [error, setError] = useState('')
  const [view, setView] = useState<'auto' | 'text' | 'hex'>('auto')
  // the JSON viewer: valid JSON text (or a JSON column) gets Format / Compact buttons
  const isJson =
    !p.binary && /json/i.test(p.type + ' ') ? validJson(text) : looksJson(text) && validJson(text)

  const { binary, value, fetchFull } = p
  useEffect(() => {
    if (!binary || value === null || knownBytes(value) !== null) return
    fetchFull?.()
      .then((b) => setBytes(b ?? ''))
      .catch((e) => setError(e.message))
  }, [binary, value, fetchFull])

  // Escape closes even when focus stayed on the grid behind the dialog
  const { onClose } = p
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const raw = bytes ? fromBase64(bytes) : new Uint8Array()
  const mime = MAGIC.find(([, sig]) => sig.every((b, i) => raw[i] === b))?.[0]
  const hexPreview = [...raw.subarray(0, 2048)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
    .replace(/((?:\S\S ){16})/g, '$1\n')

  const load = async (): Promise<void> => {
    const b = await window.api.readFile()
    if (b === null) return
    if (p.binary) {
      setBytes(b)
      setIsNull(false)
    } else setText(new TextDecoder().decode(fromBase64(b)))
  }
  const save = (): void => {
    const b = p.binary ? (bytes ?? '') : toBase64(new TextEncoder().encode(text))
    window.api.saveFile(b)
  }
  const apply = (): void => {
    p.onApply(isNull ? null : p.binary ? { base64: bytes ?? '' } : text)
    p.onClose()
  }

  return (
    <div className="modal-back">
      <div className="modal value-editor">
        <CloseX onClick={p.onClose} />
        <div className="modal-title">
          {p.column} <span className="muted">{p.type}</span>
        </div>
        {p.binary ? (
          <div className="binary-view">
            {error && <pre className="msg err">{error}</pre>}
            {isNull ? (
              <div className="muted">(NULL)</div>
            ) : bytes === null ? (
              <div className="muted">Loading…</div>
            ) : (
              <>
                <div className="muted">
                  {raw.length} bytes{' '}
                  <span className="seg">
                    {(['auto', 'text', 'hex'] as const).map((m) => (
                      <button key={m} className={view === m ? 'on' : ''} onClick={() => setView(m)}>
                        {{ auto: mime ? 'Image' : 'Auto', text: 'Text', hex: 'Hex' }[m]}
                      </button>
                    ))}
                  </span>
                </div>
                {view === 'text' ? (
                  <pre className="hex">{new TextDecoder().decode(raw.subarray(0, 200000))}</pre>
                ) : mime && view === 'auto' ? (
                  <img src={`data:${mime};base64,${bytes}`} alt="" />
                ) : (
                  <pre className="hex">
                    {hexPreview}
                    {raw.length > 2048 && '\n…'}
                  </pre>
                )}
              </>
            )}
          </div>
        ) : (
          <textarea
            className={isJson ? 'json' : ''}
            autoFocus
            value={isNull ? '' : text}
            placeholder={isNull ? '(NULL)' : ''}
            readOnly={p.readOnly}
            onChange={(e) => {
              setText(e.target.value)
              setIsNull(false)
            }}
          />
        )}
        <div className="modal-buttons">
          {isJson && !p.readOnly && (
            <>
              <button onClick={() => setText(JSON.stringify(JSON.parse(text), null, 2))}>
                Format JSON
              </button>
              <button onClick={() => setText(JSON.stringify(JSON.parse(text)))}>
                Compact JSON
              </button>
            </>
          )}
          {!p.readOnly && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={isNull}
                  onChange={(e) => setIsNull(e.target.checked)}
                />{' '}
                Set NULL
              </label>
              <button onClick={load}>Load from file…</button>
            </>
          )}
          <button onClick={save} disabled={p.binary && !bytes}>
            Save to file…
          </button>
          <span className="spacer" />
          {!p.readOnly && (
            <button
              className="primary"
              onClick={apply}
              disabled={p.binary && bytes === null && !isNull}
            >
              Apply
            </button>
          )}
          <button onClick={p.onClose}>{p.readOnly ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  )
}
