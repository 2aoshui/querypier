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

test('SFTP · UTF-8 读写、实时尾部、同大小冲突及二进制保护', { timeout: 15000 }, async (t) => {
  const { profile, options, files } = await fixture(t)
  const ssh = await openSsh(profile, options)
  t.after(() => ssh.close())
  const name = '服务.conf',
    path = '/demo/' + name
  const read = () => ssh.readRemote('/demo', name, false)
  files.set(path, Buffer.from('\ufeff原始\r\n'))
  const file = await read()
  assert.equal(file.text, '\ufeff原始\r\n')
  const text = '\ufeff修改\r\n' + '配置'.repeat(16000)
  const saved = await ssh.saveRemote('/demo', name, text, file.version)
  assert.equal((await read()).version, saved.version)
  assert.equal(files.get(path)?.toString(), text)
  const tail = await ssh.readRemote('/demo', name, true)
  assert.equal(tail.partial, true)
  assert.ok(text.endsWith(tail.text))
  files.set(path, Buffer.from(text.replace('修改', '变化')))
  await assert.rejects(ssh.saveRemote('/demo', name, '替换', saved.version), /已变化/)
  assert.ok(files.get(path)?.toString().includes('变化'))
  assert.ok(![...files.keys()].some((k) => k.includes('.querypier-')))
  files.set(path, Buffer.from([0, 1, 2]))
  await assert.rejects(read(), /UTF-8/)
  files.set(path, Buffer.alloc(2100000, 65))
  await assert.rejects(read(), /上限/)
  assert.equal((await ssh.readRemote('/demo', name, true)).text.length, 65536)
})

test('SSH 支持单连接多开独立终端窗口，关闭其一不影响其余会话', { timeout: 15000 }, async (t) => {
  const { sendLine } = await import('../src/main/ssh-commands')
  const { profile, options } = await fixture(t)
  const output = new Map<string, string>()
  const waiters = new Map<string, { expected: string; resolve: () => void }>()
  const waitFor = (termId: string, expected: string) =>
    new Promise<void>((resolve) => {
      if ((output.get(termId) ?? '').includes(expected)) return resolve()
      waiters.set(termId, { expected, resolve })
    })
  let sessionClosed = 0
  const shellCloses: string[] = []
  const ssh = await openSsh(profile, {
    ...options,
    onData: (chunk, termId) => {
      const next = (output.get(termId) ?? '') + chunk
      output.set(termId, next)
      const waiter = waiters.get(termId)
      if (waiter && next.includes(waiter.expected)) {
        waiters.delete(termId)
        waiter.resolve()
      }
    },
    onShellClose: (termId) => {
      shellCloses.push(termId)
    },
    onClose: () => {
      sessionClosed++
    },
  })
  t.after(() => ssh.close())
  await ssh.start(80, 24, 'tab-1')
  await ssh.start(100, 30, 'tab-2')

  const p1 = waitFor('tab-1', 'alpha')
  const p2 = waitFor('tab-2', 'beta')
  ssh.write('alpha', 'tab-1')
  ssh.write('beta', 'tab-2')
  await Promise.all([p1, p2])
  assert.equal(output.get('tab-1')?.includes('beta'), false)
  assert.equal(output.get('tab-2')?.includes('alpha'), false)

  // Broadcast via profileId::termId reaches both independent PTYs.
  const b1 = waitFor('tab-1', 'sync-cmd\r')
  const b2 = waitFor('tab-2', 'sync-cmd\r')
  const map = new Map([[profile.id, ssh]])
  sendLine(map, [`${profile.id}::tab-1`, `${profile.id}::tab-2`], 'sync-cmd')
  await Promise.all([b1, b2])

  // Closing tab-1 must keep tab-2 and the underlying SSH connection alive.
  ssh.closeShell('tab-1')
  assert.equal(ssh.writable('tab-1'), false)
  assert.equal(ssh.writable('tab-2'), true)
  assert.equal(sessionClosed, 0)
  const p3 = waitFor('tab-2', 'still-alive')
  ssh.write('still-alive', 'tab-2')
  await p3
  assert.equal(shellCloses.length, 0)
})
