import test from 'node:test'
import assert from 'node:assert/strict'
import { expandCommandVariables, hasCommandVariables } from '../src/shared/command-vars'

test('expandCommandVariables expands {{#YYYYMMDD#}}, Java date formats, and offsets', () => {
  const now = new Date(2026, 11, 29, 9, 5, 7, 42) // 2026-12-29 09:05:07.042 local time
  assert.equal(
    expandCommandVariables('bash /opt/app/deploy.sh {{#YYYYMMDD#}}', { now }),
    'bash /opt/app/deploy.sh 20261229',
  )
  assert.equal(
    expandCommandVariables('tar -czf backup-{{#yyyyMMdd_HHmmss#}}.tar.gz /opt/app', { now }),
    'tar -czf backup-20261229_090507.tar.gz /opt/app',
  )
  assert.equal(
    expandCommandVariables('tail -n 200 app-{{#YYYY-MM-DD#}}.log', { now }),
    'tail -n 200 app-2026-12-29.log',
  )
  assert.equal(
    expandCommandVariables('grep err app-{{#YYYYMMDD -1d#}}.log', { now }),
    'grep err app-20261228.log',
  )
  assert.equal(
    expandCommandVariables('echo {{#YYYY-MM-DD HH:mm:ss.SSS +2h#}}', { now }),
    'echo 2026-12-29 11:05:07.042',
  )
  assert.equal(
    expandCommandVariables('echo {{#YY/MM/DD#}}', { now }),
    'echo 26/12/29',
  )
})

test('expandCommandVariables expands timestamps and SSH context variables while ignoring Go templates and unknown placeholders', () => {
  const now = new Date(2026, 11, 29, 12, 0, 0)
  const ctx = {
    now,
    host: '10.0.0.8',
    user: 'deploy',
    port: 2222,
    session: '生产服',
    cwd: '/opt/app/baitong',
  }
  assert.equal(
    expandCommandVariables('echo {{#USER#}}@{{#HOST#}}:{{#PORT#}} {{#CWD#}} {{#SESSION#}}', ctx),
    'echo deploy@10.0.0.8:2222 /opt/app/baitong 生产服',
  )
  assert.equal(
    expandCommandVariables('echo {{#TIMESTAMP#}} {{#TIMESTAMP_MS#}}', ctx),
    `echo ${Math.floor(now.getTime() / 1000)} ${now.getTime()}`,
  )
  // Standard Go / Docker templates and unknown {{#...#}} expressions must remain untouched.
  assert.equal(
    expandCommandVariables("docker inspect --format '{{.State.Status}}' app && echo {{#UNKNOWN#}}", ctx),
    "docker inspect --format '{{.State.Status}}' app && echo {{#UNKNOWN#}}",
  )
  assert.equal(hasCommandVariables('echo {{#YYYYMMDD#}}'), true)
  assert.equal(hasCommandVariables("docker ps --format '{{.Names}}'"), false)
})
