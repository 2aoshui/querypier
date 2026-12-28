import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { utils } from 'ssh2'
import { openSsh } from '../src/main/ssh'
import { fixture } from './ssh-fixture'
test('SSH 拒绝未知主机、记住信任并拦截密钥变化', { timeout: 15000 }, async (t) => {
  const { profile, options } = await fixture(t)
  const refuse = { ...options, confirmHost: async () => false }
  await assert.rejects(openSsh(profile, refuse), /取消信任/)
  const first = await openSsh(profile, options)
  first.close()
  const second = await openSsh(profile, refuse)
  second.close()
  const dir = join(options.dataDir, 'known-hosts')
  const [pin] = await readdir(dir)
  await writeFile(
    join(dir, pin),
    JSON.stringify({ host: profile.host, port: profile.port, fingerprint: 'changed' }),
  )
  await assert.rejects(openSsh(profile, options), /密钥已变化/)
})

test('SSH 加密私钥登录、UTF-8 终端回显和窗口调整', { timeout: 15000 }, async (t) => {
  const pair = utils.generateKeyPairSync('ed25519', {
    cipher: 'aes256-ctr',
    passphrase: 'local-test',
    rounds: 4,
  })
  const { profile, options, dimensions } = await fixture(t, pair.public)
  profile.keyFile = join(options.dataDir, 'key')
  await writeFile(profile.keyFile, pair.private, { mode: 0o600 })
  let text = ''
  let closes = 0
  let resolveEcho!: () => void
  const echoed = new Promise<void>((resolve) => {
    resolveEcho = resolve
  })
  options.onData = (chunk) => {
    text += chunk
    if (text.length >= 2) resolveEcho()
  }
  options.onClose = () => {
    closes++
  }
  const ssh = await openSsh(profile, options)
  t.after(() => ssh.close())
  await ssh.start(120, 40)
  ssh.resize(96, 28)
  ssh.write('栈桥')
  await echoed
  assert.equal(text, '栈桥')
  assert.deepEqual(dimensions, [
    [120, 40],
    [96, 28],
  ])
  ssh.close()
  ssh.close()
  assert.equal(closes, 1)
})

test('SFTP 二进制文件上传、列目录、下载与防覆盖', { timeout: 15000 }, async (t) => {
  const { profile, options } = await fixture(t)
  const ssh = await openSsh(profile, options)
  t.after(() => ssh.close())
  const local = join(options.dataDir, 'source')
  const dest = join(options.dataDir, 'dest')
  const remote = '/demo/例子.bin'
  const payload = Buffer.alloc(137045, 'abc\x00数据')
  await writeFile(local, payload)
  await ssh.upload(local, remote)
  assert.deepEqual(await ssh.list('.'), {
    path: '/demo',
    files: [{ name: '例子.bin', type: 'file', mode: 0o100600, mtime: 12345, size: payload.length }],
  })
  await assert.rejects(ssh.upload(local, remote), /重名/)
  await ssh.download(remote, dest)
  await assert.rejects(ssh.download(remote, dest), /已存在/)
  assert.deepEqual(await readFile(dest), payload)
})

test('Linux 监控只在请求后读取固定路径，复用并发及近期采样', { timeout: 15000 }, async (t) => {
  const { profile, options, files, reads } = await fixture(t)
  const ssh = await openSsh(profile, options)
  t.after(() => ssh.close())
  assert.deepEqual(reads, [])
  await assert.rejects(ssh.monitor(), /无法读取远程指标/)
  files.set('/proc/stat', Buffer.from('cpu  100 0 10 700 0 0 0 0 0 0\n'))
  files.set('/proc/meminfo', Buffer.from('MemTotal:  4000 kB\nMemFree:  500 kB\nMemAvailable:  1500 kB\n'))
  files.set('/proc/uptime', Buffer.from('7240.25 3001.94'))
  files.set('/proc/loadavg', Buffer.from('0.2 0.3 0.4 1/24 24'))
  const expected = {
    cpu: 20,
    ram: 63,
    total: 4096000,
    available: 1536000,
    swap: undefined,
    disks: [],
    network: [],
    load: [0.2, 0.3, 0.4],
    uptime: 7240.25,
  }
  assert.deepEqual(await Promise.all([ssh.monitor(), ssh.monitor()]), [expected, expected])
  assert.deepEqual(await ssh.monitor(), expected)
  assert.deepEqual(reads.sort(), [
    '/proc/loadavg',
    '/proc/meminfo',
    '/proc/stat',
    '/proc/stat',
    '/proc/uptime',
  ])
})
