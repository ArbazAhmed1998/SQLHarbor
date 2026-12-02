import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { DEFAULT_SSH, DEFAULT_SSM, type ConnConfig, type SshOptions } from '../shared/types'

const file = (): string => join(app.getPath('userData'), 'connections.json')

// On disk every secret is stored encrypted (base64, *Enc fields), never in plain text.
type StoredSsh = Omit<SshOptions, 'password' | 'passphrase'> & {
  passwordEnc?: string
  passphraseEnc?: string
}
type Stored = Omit<ConnConfig, 'password' | 'ssh'> & { passwordEnc?: string; ssh?: StoredSsh }

function decrypt(enc?: string): string {
  if (!enc || !safeStorage.isEncryptionAvailable()) return ''
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return ''
  }
}

function encrypt(save: boolean, plain: string): string | undefined {
  if (!save || !plain || !safeStorage.isEncryptionAvailable()) return undefined
  return safeStorage.encryptString(plain).toString('base64')
}

export function listConnections(): ConnConfig[] {
  if (!existsSync(file())) return []
  const stored: Stored[] = JSON.parse(readFileSync(file(), 'utf8'))
  return stored.map(({ passwordEnc, ssh, ...c }) => {
    const { passwordEnc: sshPw, passphraseEnc, ...rest } = ssh ?? {}
    return {
      ...c,
      ssm: { ...DEFAULT_SSM, ...c.ssm },
      password: decrypt(passwordEnc),
      // connections saved before the SSH tab existed get its defaults
      ssh: { ...DEFAULT_SSH, ...rest, password: decrypt(sshPw), passphrase: decrypt(passphraseEnc) }
    }
  })
}

export function saveConnections(conns: ConnConfig[]): void {
  const stored: Stored[] = conns.map(({ password, ssh, ...c }) => {
    const { password: sshPw, passphrase, ...rest } = ssh
    return {
      ...c,
      passwordEnc: encrypt(c.savePassword, password),
      ssh: {
        ...rest,
        passwordEnc: encrypt(c.savePassword, sshPw),
        passphraseEnc: encrypt(c.savePassword, passphrase)
      }
    }
  })
  writeFileSync(file(), JSON.stringify(stored, null, 2), { mode: 0o600 }) // owner-only where the OS supports it
}
