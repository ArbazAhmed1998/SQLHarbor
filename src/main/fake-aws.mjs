// Stand-in for the AWS CLI in ssm.test.ts: `ec2 describe-instances` prints an id, `ssm start-session` forwards the
// local port to 127.0.0.1:$FAKE_TARGET_PORT through a child process (like aws.exe + session-manager-plugin.exe).
import { appendFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { spawn } from 'node:child_process'

const a = process.argv.slice(2)
const log = (s) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, s + '\n')
if (process.env.FAKE_FAIL === 'expired') {
  console.error(
    'An error occurred (ExpiredToken) when calling the DescribeInstances operation: The security token included in the request is expired'
  )
  process.exit(254)
}
if (a[0] === '--plugin') {
  const server = createServer((c) => {
    const t = connect(Number(process.env.FAKE_TARGET_PORT), '127.0.0.1')
    c.pipe(t).pipe(c)
    c.on('error', () => t.destroy())
    t.on('error', () => c.destroy())
  })
  server.listen(Number(a[1]), '127.0.0.1', () => {
    log('plugin ' + process.pid)
    console.log(
      'Starting session with SessionId: fake\nPort ' +
        a[1] +
        ' opened for sessionId fake.\nWaiting for connections...'
    )
  })
} else if (a.includes('ec2')) {
  log('ec2 ' + a.join(' '))
  console.log('i-0fake12345')
} else {
  const params = a[a.indexOf('--parameters') + 1]
  log('start ' + a.join(' '))
  const port = /localPortNumber=(\d+)/.exec(params)[1]
  // like the real aws.exe, ends when its plugin ends
  spawn(process.execPath, [process.argv[1], '--plugin', port], {
    stdio: ['ignore', 'inherit', 'inherit']
  }).on('exit', () => process.exit())
  setInterval(() => {}, 1e6)
}
