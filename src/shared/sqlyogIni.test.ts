import assert from 'node:assert/strict'
import { parseSqlyogIni } from './sqlyogIni'

const ini = [
  '[SQLYOG]',
  'Host=ignored',
  '[Connection 1]',
  'Name=Prod',
  'Host=db.example.com',
  'User=app',
  'Password=ENCODEDSECRET',
  'Port=3307',
  'Database=shop',
  'compressedprotocol=1',
  'SSH=1',
  'SshHost=bastion.example.com',
  'SshPort=2222',
  'SshUser=ec2-user',
  'SshPrivateRadio=1',
  'SSHPrivateKeyPath=C:\\keys\\id.pem',
  'SslChecked=1',
  'CA=C:\\certs\\ca.pem',
  'init_command=SET NAMES utf8mb4',
  'keep_alive=30',
  '[Connection 2]',
  'Name=Old tunnel',
  'Host=h',
  'Tunnel=1',
  '[Connection 3]',
  'Name=No host',
  'Host=',
  '[Connection 4]',
  'Name=Plain',
  'Host=localhost',
  'User=root'
].join('\r\n')

const r = parseSqlyogIni(ini)
assert.equal(r.conns.length, 2, 'only [Connection N] sections with a host and no HTTP tunnel')
assert.equal(r.skipped.length, 2)
assert.match(r.skipped[0], /Old tunnel.*HTTP tunnelling/)
assert.match(r.skipped[1], /No host/)
const p = r.conns[0]
assert.deepEqual([p.name, p.host, p.port, p.user, p.database], ['Prod', 'db.example.com', 3307, 'app', 'shop'])
assert.ok(p.compress && p.initCommands === 'SET NAMES utf8mb4' && p.keepAlive === 30)
assert.deepEqual(p.ssh && [p.ssh.enabled, p.ssh.host, p.ssh.port, p.ssh.user, p.ssh.auth, p.ssh.privateKey], [
  true, 'bastion.example.com', 2222, 'ec2-user', 'key', 'C:\\keys\\id.pem'
])
assert.ok(p.ssl?.enabled && p.ssl.ca === 'C:\\certs\\ca.pem' && !p.ssl.verify)
assert.ok(!JSON.stringify(r).includes('ENCODEDSECRET'), 'the encoded password is never imported')
const d = r.conns[1]
assert.deepEqual([d.port, d.ssh?.enabled, d.ssh?.port, d.ssl?.enabled], [3306, false, 22, false], 'defaults')
assert.deepEqual(parseSqlyogIni('not an ini file'), { conns: [], skipped: [] })
console.log('sqlyogIni: all tests passed')
