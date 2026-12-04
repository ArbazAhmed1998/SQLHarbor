import { DEFAULT_SSH, type ConnConfig } from './types'

export interface SqlyogImport {
  conns: Partial<ConnConfig>[]
  /** one line per connection that could not be imported, with the reason */
  skipped: string[]
}

/** SQLyog keeps its connections in sqlyog.ini, one [Connection N] section each. SQLyog stores passwords in its
 *  own encoding, so they are never read: the user types them again. */
export function parseSqlyogIni(text: string): SqlyogImport {
  const out: SqlyogImport = { conns: [], skipped: [] }
  let cur: Record<string, string> | null = null
  const finish = (): void => {
    if (!cur) return
    const v = cur
    const name = v.name || v.host || 'SQLyog connection'
    if (!v.host) out.skipped.push(`${name}: no host`)
    else if (v.tunnel === '1') out.skipped.push(`${name}: uses HTTP tunnelling, which SQLHarbor does not support`)
    else
      out.conns.push({
        name,
        host: v.host,
        port: Number(v.port) || 3306,
        user: v.user ?? '',
        database: v.database ?? '',
        compress: v.compressedprotocol === '1',
        initCommands: v.init_command ?? '',
        keepAlive: Number(v.keep_alive) || 0,
        ssl: {
          enabled: v.sslchecked === '1',
          ca: v.ca ?? '',
          cert: v.client_cert ?? '',
          key: v.client_key ?? '',
          cipher: v.cipher ?? '',
          verify: false
        },
        ssh: {
          ...DEFAULT_SSH,
          enabled: v.ssh === '1',
          host: v.sshhost ?? '',
          port: Number(v.sshport) || 22,
          user: v.sshuser ?? '',
          auth: v.sshprivateradio === '1' ? 'key' : 'password',
          privateKey: v.sshprivatekeypath ?? ''
        }
      })
    cur = null
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const sec = /^\[(.+)\]$/.exec(line)
    if (sec) {
      finish()
      cur = /^connection \d+$/i.test(sec[1]) ? {} : null
    } else if (cur) {
      const i = line.indexOf('=')
      if (i > 0) cur[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
    }
  }
  finish()
  return out
}
