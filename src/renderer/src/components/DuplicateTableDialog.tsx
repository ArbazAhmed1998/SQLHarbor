import { useEscape } from '../useEscape'
import { CloseX } from './CloseX'
import { useEffect, useState } from 'react'
import type { ColumnInfo } from '../../../shared/types'

interface Props {
  sessionId: string
  db: string
  table: string
  onDone: (newName: string) => void
  onClose: () => void
}

/** SQLyog's "Duplicate Table Structure/Data" dialog. */
export function DuplicateTableDialog(p: Props): React.JSX.Element {
  useEscape(p.onClose)
  const [name, setName] = useState(p.table + '_copy')
  const [cols, setCols] = useState<ColumnInfo[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [indexes, setIndexes] = useState(true)
  const [foreignKeys, setForeignKeys] = useState(true)
  const [triggers, setTriggers] = useState(false)
  const [data, setData] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const { sessionId, db, table } = p
  useEffect(() => {
    window.api
      .columns(sessionId, db, table)
      .then((c) => {
        setCols(c)
        setChecked(new Set(c.map((x) => x.name)))
      })
      .catch((e) => setError(e.message))
  }, [sessionId, db, table])

  const all = cols.length > 0 && checked.size === cols.length
  const toggle = (n: string): void => {
    const s = new Set(checked)
    if (s.has(n)) s.delete(n)
    else s.add(n)
    setChecked(s)
  }

  const copy = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await window.api.duplicateTable(sessionId, db, table, {
        newName: name.trim(),
        // keep the table's column order
        columns: all ? [] : cols.map((c) => c.name).filter((c) => checked.has(c)),
        indexes,
        foreignKeys,
        triggers,
        data
      })
      p.onDone(name.trim())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-back">
      <form
        className="modal dup-dialog"
        onSubmit={(e) => {
          e.preventDefault()
          copy()
        }}
      >
        <CloseX onClick={p.onClose} />
        <div className="modal-title">Duplicate Table</div>
        <div className="muted">
          Copy `{db}`.`{table}` to
        </div>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => e.target.select()}
        />
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setChecked(new Set(e.target.checked ? cols.map((c) => c.name) : []))}
          />{' '}
          With all fields
        </label>
        <div className="field-list">
          {cols.map((c) => (
            <label key={c.name}>
              <input
                type="checkbox"
                checked={checked.has(c.name)}
                onChange={() => toggle(c.name)}
              />{' '}
              {c.name} <span className="muted">{c.type}</span>
            </label>
          ))}
        </div>
        <label>
          <input type="checkbox" checked={indexes} onChange={(e) => setIndexes(e.target.checked)} />{' '}
          With indexes
        </label>
        <label>
          <input
            type="checkbox"
            checked={foreignKeys}
            onChange={(e) => setForeignKeys(e.target.checked)}
          />{' '}
          With foreign keys
        </label>
        <label>
          <input
            type="checkbox"
            checked={triggers}
            onChange={(e) => setTriggers(e.target.checked)}
          />{' '}
          With triggers
        </label>
        <div className="radios">
          <label>
            <input type="radio" checked={!data} onChange={() => setData(false)} /> Structure only
          </label>
          <label>
            <input type="radio" checked={data} onChange={() => setData(true)} /> Structure and data
          </label>
        </div>
        <div className="hint">
          Foreign keys are not copied (their names must be unique in the database). Copied triggers
          are named &lt;trigger&gt;_&lt;new table&gt;.
        </div>
        {error && <pre className="msg err">{error}</pre>}
        <div className="modal-buttons">
          <span className="spacer" />
          <button
            className="primary"
            type="submit"
            disabled={busy || !name.trim() || !checked.size}
          >
            {busy ? 'Copying…' : 'Copy'}
          </button>
          <button type="button" onClick={p.onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  )
}
