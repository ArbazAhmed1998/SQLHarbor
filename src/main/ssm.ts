// AWS SSM port-forward tunnels: runs the AWS CLI (`aws ssm start-session`, needs the Session Manager plugin)
// and hands out a local port that reaches cfg.host:cfg.port as seen from the EC2 instance.
// db.ts and clickhouse.ts both use it; one tunnel is shared by every connection to the same target.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import type { ConnConfig } from '../shared/types'

/** The command that runs the AWS CLI; tests point it at a fake one. */
export const aws = { cmd: 'aws', prefix: [] as string[] }

const PLUGIN_DIR = 'C:\\Program Files\\Amazon\\SessionManagerPlugin\\bin'
/** the plugin may not be on PATH (the script adds it the same way) */
const env = (): NodeJS.ProcessEnv =>
  process.platform === 'win32' && existsSync(PLUGIN_DIR)
    ? { ...process.env, Path: `${process.env.Path ?? process.env.PATH ?? ''};${PLUGIN_DIR}` }
    : process.env

/** how often an open connection pings through its tunnel (AWS closes an idle SSM session, 20 min by default) */
export const timing = { keepAlive: 180000 }

/** a tunnel with no user left stays up this long: reconnect and Cancel (a second connection) reuse it */
const GRACE_MS = 30000

interface Tunnel {
  child?: ChildProcess
  port: Promise<number>
  users: number
  idle?: NodeJS.Timeout
}
const tunnels = new Map<string, Tunnel>()

function kill(t: Tunnel): void {
  clearTimeout(t.idle)
  const pid = t.child?.pid
  if (!pid || t.child!.exitCode !== null) return
  // aws.exe starts session-manager-plugin.exe: killing only the parent would leave the plugin holding the port
  if (process.platform === 'win32')
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
  else
    try {
      process.kill(-pid)
    } catch {
      t.child?.kill()
    }
}

/** Stops every tunnel (app quit, or all connections closed). */
export function killAll(): void {
  for (const t of tunnels.values()) kill(t)
  tunnels.clear()
}
process.on('exit', killAll)

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer().on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })

const base = (cfg: ConnConfig): string[] => [
  ...aws.prefix,
  ...(cfg.ssm?.profile ? ['--profile', cfg.ssm.profile] : []),
  ...(cfg.ssm?.region ? ['--region', cfg.ssm.region] : [])
]

function hint(out: string): string {
  if (/ExpiredToken|expired|Unable to locate credentials|InvalidClientTokenId|SSO|token/i.test(out))
    return '\nYour AWS login may have expired. Renew it (for example run use-mfa) and try again.'
  if (/SessionManagerPlugin is not found|session-manager-plugin/i.test(out))
    return '\nInstall the AWS Session Manager plugin: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html'
  return ''
}

/** `i-0abc…` is used as is; anything else is the instance's Name tag (it must be running). */
function instanceId(cfg: ConnConfig): Promise<string> {
  const name = cfg.ssm!.instance.trim()
  if (/^i-[0-9a-f]+$/i.test(name)) return Promise.resolve(name)
  return new Promise((resolve, reject) =>
    execFile(
      aws.cmd,
      [
        ...base(cfg),
        'ec2',
        'describe-instances',
        '--filters',
        `Name=tag:Name,Values=${name}`,
        'Name=instance-state-name,Values=running',
        '--query',
        'Reservations[0].Instances[0].InstanceId',
        '--output',
        'text'
      ],
      { env: env(), windowsHide: true, timeout: cfg.connectTimeout * 1000 },
      (err, stdout, stderr) => {
        const id = stdout.trim()
        if (err) {
          const out = (stderr || err.message).trim()
          return reject(new Error(`AWS SSM: ${out}${hint(out)}`))
        }
        if (!id || id === 'None')
          return reject(new Error(`AWS SSM: no running EC2 instance named "${name}" was found.`))
        resolve(id)
      }
    )
  )
}

function start(cfg: ConnConfig, key: string): Tunnel {
  const t = { users: 0 } as Tunnel
  t.port = (async () => {
    const [id, port] = await Promise.all([instanceId(cfg), freePort()])
    return new Promise<number>((resolve, reject) => {
      const child = (t.child = spawn(
        aws.cmd,
        [
          ...base(cfg),
          'ssm',
          'start-session',
          '--target',
          id,
          '--document-name',
          'AWS-StartPortForwardingSessionToRemoteHost',
          '--parameters',
          `host=${cfg.host},portNumber=${cfg.port},localPortNumber=${port}`
        ],
        { env: env(), windowsHide: true, detached: process.platform !== 'win32' }
      ))
      let out = ''
      const fail = (e: Error): void => {
        kill(t)
        reject(e)
      }
      const timer = setTimeout(
        () =>
          fail(
            new Error(
              `AWS SSM: the tunnel did not open within ${cfg.connectTimeout} s.\n${out.trim()}`
            )
          ),
        cfg.connectTimeout * 1000
      )
      const onData = (d: Buffer): void => {
        out += d
        // the plugin prints this once the local port accepts connections
        if (out.includes('Waiting for connections')) {
          clearTimeout(timer)
          resolve(port)
        }
      }
      child.stdout!.on('data', onData)
      child.stderr!.on('data', onData)
      child.on('error', (e) =>
        fail(
          new Error(
            (e as NodeJS.ErrnoException).code === 'ENOENT'
              ? 'AWS SSM: the AWS CLI ("aws") was not found. Install it and open SQLHarbor again.'
              : 'AWS SSM: ' + e.message
          )
        )
      )
      child.on('exit', () => {
        clearTimeout(timer)
        if (tunnels.get(key) === t) tunnels.delete(key) // the next connection starts a new one
        reject(new Error(`AWS SSM: the tunnel closed.\n${out.trim()}${hint(out)}`))
      })
    })
  })()
  tunnels.set(key, t)
  // a failed start must not stay in the map
  t.port.catch(() => tunnels.get(key) === t && tunnels.delete(key))
  return t
}

/** A local port that reaches the connection's host:port through SSM. Call `release` when the connection closes. */
export async function acquire(cfg: ConnConfig): Promise<{ port: number; release: () => void }> {
  const o = cfg.ssm!
  const key = [o.profile, o.region, o.instance, cfg.host, cfg.port].join('|')
  const t = tunnels.get(key) ?? start(cfg, key)
  t.users++
  clearTimeout(t.idle)
  let done = false
  const release = (): void => {
    if (done) return
    done = true
    if (--t.users > 0) return
    t.idle = setTimeout(() => {
      if (tunnels.get(key) === t) tunnels.delete(key)
      kill(t)
    }, GRACE_MS)
    t.idle.unref()
  }
  try {
    return { port: await t.port, release }
  } catch (e) {
    release()
    throw e
  }
}
