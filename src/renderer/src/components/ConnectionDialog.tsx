import { useEffect, useState } from 'react'
import { DEFAULT_SSH, DEFAULT_SSM, type ConnConfig, type SessionInfo } from '../../../shared/types'
import { parseSqlyogIni } from '../../../shared/sqlyogIni'
import { ask, askConfirm } from './Ask'
import { useEscape } from '../useEscape'
import { CloseX } from './CloseX'

const COLORS = [
  '#ffffff',
  '#f4cccc',
  '#fce5cd',
  '#fff2cc',
  '#d9ead3',
  '#d0e0e3',
  '#cfe2f3',
  '#d9d2e9'
]

// eslint-disable-next-line react-refresh/only-export-components
export function newConfig(name = 'New Connection'): ConnConfig {
  return {
    id: crypto.randomUUID(),
    name,
    color: COLORS[0],
    host: 'localhost',
    port: 3306,
    user: 'root',
    password: '',
    savePassword: true,
    database: '',
    // like SQLyog: much faster for big results over a distant server
    compress: true,
    connectTimeout: 30,
    initCommands: '',
    ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
    ssh: { ...DEFAULT_SSH },
    ssm: { ...DEFAULT_SSM }
  }
}

const defaultPort = (kind: ConnConfig['kind'], ssl: boolean): number =>
  kind === 'clickhouse' ? (ssl ? 8443 : 8123) : 3306

type Tab = 'mysql' | 'ssh' | 'ssm' | 'ssl' | 'advanced'

interface Props {
  onConnect: (cfg: ConnConfig, info: SessionInfo) => void
  onCancel: () => void
  /** start on this saved connection (from the Welcome page) */
  initialId?: string
  /** open the Import file chooser straight away (from the Welcome page) */
  importOnOpen?: boolean
}

export function ConnectionDialog({
  onConnect,
  onCancel,
  initialId,
  importOnOpen
}: Props): React.JSX.Element {
  useEscape(onCancel)
  const [conns, setConns] = useState<ConnConfig[]>([])
  const [loaded, setLoaded] = useState(false)
  const [cur, setCur] = useState<ConnConfig>(newConfig())
  const [tab, setTab] = useState<Tab>('mysql')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    window.api.listConnections().then((list) => {
      setConns(list)
      const last = initialId ?? localStorage.getItem('lastConnection')
      const pick = list.find((c) => c.id === last) ?? list[0]
      if (pick) setCur(pick)
      setLoaded(true)
    })
  }, [])

  const set = <K extends keyof ConnConfig>(k: K, v: ConnConfig[K]): void =>
    setCur((c) => ({ ...c, [k]: v }))
  const setSsh = <K extends keyof ConnConfig['ssh']>(k: K, v: ConnConfig['ssh'][K]): void =>
    setCur((c) => ({
      ...c,
      ssh: { ...c.ssh, [k]: v },
      ssm: k === 'enabled' && v && c.ssm ? { ...c.ssm, enabled: false } : c.ssm
    }))
  const ssmo = cur.ssm ?? DEFAULT_SSM
  // SSH and SSM both carry the connection: only one at a time
  const setSsm = <K extends keyof typeof ssmo>(k: K, v: (typeof ssmo)[K]): void =>
    setCur((c) => ({
      ...c,
      ssm: { ...(c.ssm ?? DEFAULT_SSM), [k]: v },
      ssh: k === 'enabled' && v ? { ...c.ssh, enabled: false } : c.ssh
    }))
  /** switching the server type also switches the usual port and login */
  const setKind = (kind: 'mysql' | 'clickhouse'): void =>
    setCur((c) => ({
      ...c,
      kind,
      port: [3306, 8123, 8443].includes(c.port) ? defaultPort(kind, c.ssl.enabled) : c.port,
      user:
        c.user === 'root' && kind === 'clickhouse'
          ? 'default'
          : c.user === 'default' && kind === 'mysql'
            ? 'root'
            : c.user
    }))
  const setSsl = <K extends keyof ConnConfig['ssl']>(k: K, v: ConnConfig['ssl'][K]): void =>
    setCur((c) => ({ ...c, ssl: { ...c.ssl, [k]: v } }))

  const persist = async (list: ConnConfig[]): Promise<void> => {
    setConns(list)
    await window.api.saveConnections(list)
  }
  const save = (): Promise<void> =>
    persist(
      conns.some((c) => c.id === cur.id)
        ? conns.map((c) => (c.id === cur.id ? cur : c))
        : [...conns, cur]
    )

  const add = async (): Promise<void> => {
    const name = await ask('Connection name', 'New Connection')
    if (name) setCur(newConfig(name))
  }
  const clone = async (): Promise<void> => {
    const name = await ask('Name for the copy', cur.name + ' (copy)')
    if (name) setCur({ ...cur, id: crypto.randomUUID(), name })
  }
  const rename = async (): Promise<void> => {
    const name = await ask('New name', cur.name)
    if (!name) return
    const next = { ...cur, name }
    setCur(next)
    if (conns.some((c) => c.id === cur.id))
      await persist(conns.map((c) => (c.id === cur.id ? next : c)))
  }
  const remove = async (): Promise<void> => {
    if (!(await askConfirm(`Delete connection "${cur.name}"?`))) return
    const rest = conns.filter((c) => c.id !== cur.id)
    await persist(rest)
    setCur(rest[0] ?? newConfig())
  }

  // connection details travel without any password or passphrase
  const exportDetails = async (): Promise<void> => {
    const file = await window.api.saveAs(`${cur.name}.sqlharbor-connection.json`, 'json')
    if (!file) return
    const safe = { ...cur, password: '', ssh: { ...cur.ssh, password: '', passphrase: '' } }
    await window.api.writeText(file, JSON.stringify([safe], null, 2))
    setMsg({ ok: true, text: `Saved to ${file} (without passwords)` })
  }
  const importDetails = async (base = conns): Promise<void> => {
    const file = await window.api.openAny('Import connection details', 'json,ini')
    if (!file) return
    try {
      const text = await window.api.readText(file)
      // SQLyog's sqlyog.ini starts with a [section]; anything else is a SQLHarbor export
      const sq = /^\s*\[/.test(text) ? parseSqlyogIni(text) : null
      if (sq && !sq.conns.length)
        throw new Error(sq.skipped.join('; ') || 'no [Connection] sections found')
      const raw = sq ? sq.conns : JSON.parse(text)
      const list: ConnConfig[] = (Array.isArray(raw) ? raw : [raw]).map((c: ConnConfig) => ({
        ...newConfig(),
        ...c,
        id: crypto.randomUUID(),
        password: '',
        ssh: { ...DEFAULT_SSH, ...c.ssh, password: '', passphrase: '' },
        ssm: { ...DEFAULT_SSM, ...c.ssm }
      }))
      const next = [...base, ...list]
      await persist(next)
      setCur(list[0])
      setMsg({
        ok: true,
        text:
          `Imported ${list.length} connection(s)${sq ? ' from SQLyog' : ''}. Enter the passwords to connect.` +
          (sq?.skipped.length ? ` Skipped: ${sq.skipped.join('; ')}.` : '')
      })
    } catch (e) {
      setMsg({ ok: false, text: 'Could not import: ' + (e as Error).message })
    }
  }
  // opened by "Import from SQLyog" on the Welcome page: choose the file once the saved list is here
  useEffect(() => {
    if (!loaded || !importOnOpen) return
    const t = setTimeout(() => void importDetails(conns), 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the saved list has been read
  }, [loaded])

  const attempt = async (connect: boolean): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      if (!connect) {
        const info = await window.api.testConnection(cur)
        setMsg({
          ok: true,
          text: `Connection successful!\nServer version: ${info.serverVersion}\nSSL: ${info.sslCipher || 'not used'}`
        })
      } else {
        const info = await window.api.openSession(cur)
        await save()
        localStorage.setItem('lastConnection', cur.id)
        onConnect(cur, info)
      }
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const pickFile = async (k: 'ca' | 'cert' | 'key', title: string): Promise<void> => {
    const p = await window.api.openFile(title)
    if (p) setSsl(k, p)
  }

  const fileRow = (k: 'ca' | 'cert' | 'key', label: string): React.JSX.Element => (
    <label className="row">
      <span>{label}</span>
      <input
        disabled={!cur.ssl.enabled}
        value={cur.ssl[k]}
        onChange={(e) => setSsl(k, e.target.value)}
      />
      <button disabled={!cur.ssl.enabled} onClick={() => pickFile(k, label)}>
        …
      </button>
    </label>
  )

  return (
    <div className="modal-back">
      <div className="modal conn-dialog">
        <CloseX onClick={onCancel} />
        <div className="modal-title">Connect to MySQL Host</div>
        <div className="conn-saved">
          <span>Saved Connections</span>
          <select
            value={cur.id}
            onChange={async (e) => {
              const c = conns.find((x) => x.id === e.target.value)
              const saved = conns.find((x) => x.id === cur.id)
              if (saved && JSON.stringify(saved) !== JSON.stringify(cur)) {
                if (
                  !(await askConfirm(
                    `Discard the changes to "${cur.name}" that you have not saved?`
                  ))
                )
                  return
              }
              if (c) setCur(c)
              setMsg(null)
            }}
          >
            {!conns.some((c) => c.id === cur.id) && (
              <option value={cur.id}>{cur.name} (unsaved)</option>
            )}
            {conns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button onClick={add}>New…</button>
          <button onClick={clone}>Clone…</button>
          <button onClick={save}>Save</button>
          <button onClick={rename}>Rename…</button>
          <button onClick={remove} disabled={!conns.some((c) => c.id === cur.id)}>
            Delete
          </button>
          <button
            onClick={exportDetails}
            title="Save this connection's settings to a file (without passwords)"
          >
            Export…
          </button>
          <button onClick={() => importDetails()} title="Add connections from a SQLHarbor export or from SQLyog (sqlyog.ini in %APPDATA%\SQLyog)">
            Import…
          </button>
        </div>

        <div className="tabs">
          {(['mysql', 'ssh', 'ssm', 'ssl', 'advanced'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>
              {
                {
                  mysql: cur.kind === 'clickhouse' ? 'ClickHouse' : 'MySQL',
                  ssh: 'SSH',
                  ssm: 'AWS SSM',
                  ssl: 'SSL',
                  advanced: 'Advanced'
                }[t]
              }
              {t === 'ssm' && <span className="soon">Coming soon</span>}
            </button>
          ))}
        </div>

        <div className="tab-body form">
          {tab === 'mysql' && (
            <>
              <label className="row">
                <span>Server Type</span>
                <select
                  value={cur.kind ?? 'mysql'}
                  onChange={(e) => setKind(e.target.value as 'mysql' | 'clickhouse')}
                >
                  <option value="mysql">MySQL / MariaDB</option>
                  {/* coming soon: still selectable for a connection that already uses it */}
                  <option value="clickhouse" disabled={cur.kind !== 'clickhouse'}>
                    ClickHouse (HTTP) - coming soon
                  </option>
                </select>
              </label>
              <label className="row">
                <span>{cur.kind === 'clickhouse' ? 'ClickHouse' : 'MySQL'} Host Address</span>
                <input value={cur.host} onChange={(e) => set('host', e.target.value)} autoFocus />
              </label>
              <label className="row">
                <span>Username</span>
                <input value={cur.user} onChange={(e) => set('user', e.target.value)} />
              </label>
              <label className="row">
                <span>Password</span>
                <input
                  type="password"
                  value={cur.password}
                  onChange={(e) => set('password', e.target.value)}
                />
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={cur.savePassword}
                  onChange={(e) => set('savePassword', e.target.checked)}
                />
                Save Password
              </label>
              <label className="row">
                <span>Port</span>
                <input
                  type="number"
                  value={cur.port}
                  onChange={(e) =>
                    set('port', Number(e.target.value) || defaultPort(cur.kind, cur.ssl.enabled))
                  }
                />
              </label>
              <label className="row">
                <span>Database</span>
                <input
                  value={cur.database}
                  placeholder="(optional)"
                  onChange={(e) => set('database', e.target.value)}
                />
              </label>
              <label className="row">
                <span>Database(s) to show</span>
                <input
                  value={cur.dbFilter ?? ''}
                  placeholder="all (or comma separated names)"
                  onChange={(e) => set('dbFilter', e.target.value)}
                />
              </label>
              <div className="row">
                <span>Connection Color</span>
                <div className="colors">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      className={'swatch' + (cur.color === c ? ' on' : '')}
                      style={{ background: c }}
                      onClick={() => set('color', c)}
                      aria-label={'Color ' + c}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
          {tab === 'ssl' && (
            <>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={cur.ssl.enabled}
                  onChange={(e) => {
                    setSsl('enabled', e.target.checked)
                    // ClickHouse speaks HTTPS on its own port
                    if (cur.kind === 'clickhouse' && [8123, 8443].includes(cur.port))
                      set('port', defaultPort('clickhouse', e.target.checked))
                  }}
                />
                Use SSL Encryption
              </label>
              {fileRow('ca', 'CA Certificate')}
              {fileRow('key', 'Client Key')}
              {fileRow('cert', 'Client Certificate')}
              <label className="row">
                <span>Cipher (optional)</span>
                <input
                  disabled={!cur.ssl.enabled}
                  value={cur.ssl.cipher}
                  onChange={(e) => setSsl('cipher', e.target.value)}
                />
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  disabled={!cur.ssl.enabled}
                  checked={cur.ssl.verify}
                  onChange={(e) => setSsl('verify', e.target.checked)}
                />
                Verify server certificate against the CA
              </label>
              <p className="hint">
                Leave the files empty to encrypt without certificates. Client key + certificate are
                only needed when the MySQL user requires X509.
              </p>
              {cur.ssl.enabled && !cur.ssl.verify && (
                <p className="hint warn">
                  Encrypted, but the server&apos;s identity is not checked: someone on the network
                  could pose as the server. Tick the box above and choose a CA certificate to check
                  it.
                </p>
              )}
              {!cur.ssl.enabled &&
                !cur.ssh.enabled &&
                !cur.ssm?.enabled &&
                !/^(localhost|127\.|::1)/.test(cur.host) && (
                  <p className="hint warn">
                    Not encrypted: your password and data cross the network in clear text. Turn on
                    SSL above, or connect through an SSH or AWS SSM tunnel.
                  </p>
                )}
            </>
          )}
          {tab === 'ssh' && (
            <>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={cur.ssh.enabled}
                  onChange={(e) => setSsh('enabled', e.target.checked)}
                />
                Use SSH Tunneling
              </label>
              <fieldset disabled={!cur.ssh.enabled} className="plain">
                <label className="row">
                  <span>SSH Host Address</span>
                  <input value={cur.ssh.host} onChange={(e) => setSsh('host', e.target.value)} />
                </label>
                <label className="row">
                  <span>SSH Username</span>
                  <input value={cur.ssh.user} onChange={(e) => setSsh('user', e.target.value)} />
                </label>
                <label className="row">
                  <span>SSH Port</span>
                  <input
                    type="number"
                    value={cur.ssh.port}
                    onChange={(e) => setSsh('port', Number(e.target.value) || 22)}
                  />
                </label>
                <div className="row">
                  <span>Authentication</span>
                  <label>
                    <input
                      type="radio"
                      checked={cur.ssh.auth === 'password'}
                      onChange={() => setSsh('auth', 'password')}
                    />{' '}
                    Password
                  </label>
                  <label>
                    <input
                      type="radio"
                      checked={cur.ssh.auth === 'key'}
                      onChange={() => setSsh('auth', 'key')}
                    />{' '}
                    Private Key
                  </label>
                </div>
                {cur.ssh.auth === 'password' ? (
                  <label className="row">
                    <span>SSH Password</span>
                    <input
                      type="password"
                      value={cur.ssh.password}
                      onChange={(e) => setSsh('password', e.target.value)}
                    />
                  </label>
                ) : (
                  <>
                    <label className="row">
                      <span>Private Key</span>
                      <input
                        value={cur.ssh.privateKey}
                        onChange={(e) => setSsh('privateKey', e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const f = await window.api.openFile('Private Key')
                          if (f) setSsh('privateKey', f)
                        }}
                      >
                        …
                      </button>
                    </label>
                    <label className="row">
                      <span>Passphrase</span>
                      <input
                        type="password"
                        value={cur.ssh.passphrase}
                        onChange={(e) => setSsh('passphrase', e.target.value)}
                      />
                    </label>
                  </>
                )}
              </fieldset>
              <p className="hint">
                With SSH, the MySQL Host Address on the MySQL tab is as seen from the SSH server
                (usually localhost / 127.0.0.1).
              </p>
            </>
          )}
          {tab === 'ssm' && (
            <>
              <p className="hint">AWS SSM tunneling is coming soon.</p>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={ssmo.enabled}
                  disabled={!ssmo.enabled}
                  onChange={(e) => setSsm('enabled', e.target.checked)}
                />
                Use AWS SSM Tunneling
              </label>
              <fieldset disabled={!ssmo.enabled} className="plain">
                <label className="row">
                  <span>EC2 Instance</span>
                  <input
                    value={ssmo.instance}
                    placeholder="Name tag (e.g. fp-db-tunnel) or i-0abc…"
                    onChange={(e) => setSsm('instance', e.target.value)}
                  />
                </label>
                <label className="row">
                  <span>AWS Profile</span>
                  <input
                    value={ssmo.profile}
                    placeholder="(default profile)"
                    onChange={(e) => setSsm('profile', e.target.value)}
                  />
                </label>
                <label className="row">
                  <span>AWS Region</span>
                  <input
                    value={ssmo.region}
                    placeholder="(profile's region, e.g. us-west-1)"
                    onChange={(e) => setSsm('region', e.target.value)}
                  />
                </label>
              </fieldset>
              <p className="hint">
                SQLHarbor runs the AWS CLI for you, so it needs the AWS CLI and the Session Manager
                plugin, and a valid login (renew an expired MFA session first, e.g. use-mfa). The
                Host Address and Port on the first tab are as seen from the EC2 instance, e.g. the
                RDS endpoint with port 3306, or a ClickHouse server&apos;s private IP with port
                8123.
              </p>
            </>
          )}
          {tab === 'advanced' && (
            <>
              {cur.kind !== 'clickhouse' && (
                <label className="row check">
                  <span />
                  <input
                    type="checkbox"
                    checked={cur.compress}
                    onChange={(e) => set('compress', e.target.checked)}
                  />
                  Use Compressed Protocol
                </label>
              )}
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={!!cur.protect}
                  onChange={(e) => set('protect', e.target.checked)}
                />
                Production: warn on DROP, TRUNCATE and UPDATE / DELETE without WHERE
              </label>
              {cur.kind !== 'clickhouse' && (
                <label className="row">
                  <span>SQL mode</span>
                  <input
                    value={cur.sqlMode ?? ''}
                    placeholder="server default (e.g. STRICT_ALL_TABLES)"
                    onChange={(e) => set('sqlMode', e.target.value)}
                  />
                </label>
              )}
              <label className="row">
                <span>Keep-alive interval (sec)</span>
                <input
                  type="number"
                  min={0}
                  value={cur.keepAlive ?? 0}
                  title="0 = off. For tunnels and firewalls that drop idle connections."
                  onChange={(e) => set('keepAlive', Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
              <label className="row">
                <span>Connect timeout (sec)</span>
                <input
                  type="number"
                  value={cur.connectTimeout}
                  onChange={(e) => set('connectTimeout', Number(e.target.value) || 30)}
                />
              </label>
              {cur.kind !== 'clickhouse' && (
                <label className="row top">
                  <span>Init Command(s)</span>
                  <textarea
                    rows={5}
                    value={cur.initCommands}
                    placeholder="e.g. SET NAMES utf8mb4; SET sql_mode = '';"
                    onChange={(e) => set('initCommands', e.target.value)}
                  />
                </label>
              )}
            </>
          )}
        </div>

        {msg && <pre className={msg.ok ? 'msg ok' : 'msg err'}>{msg.text}</pre>}

        <div className="modal-buttons">
          <button disabled={busy} onClick={() => attempt(false)}>
            Test Connection
          </button>
          <span className="spacer" />
          <button className="primary" disabled={busy} onClick={() => attempt(true)}>
            {busy ? 'Connecting…' : 'Connect'}
          </button>
          <button onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  )
}
