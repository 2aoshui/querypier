import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { fixture } from './ssh-fixture'
import { keyFixture } from './redis-fixture'
import { inlineGateway, openTunnel } from '../src/main/tunnel'
import { openNoSql } from '../src/main/nosql'

test('SSH 数据库隧道 · 保留内网 Host 并通过已验证跳板，多次请求后释放管道', async (t) => {
  const { profile, options, databases, forwards } = await fixture(t)
  const server = createServer((req, res) => {
    assert.equal(req.headers.host, 'db.invalid:9200')
    res.end(req.url === '/' ? '{"cluster_name":"sample"}' : '[{"index":"orders"}]')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  databases.set(9200, address.port)
  const target = {
    ...profile,
    kind: 'es' as const,
    host: 'db.invalid',
    port: 9200,
    sshId: profile.id,
    id: 'es',
    user: '',
    password: undefined,
  }
  const link = await openTunnel(target, profile, options)
  t.after(() => link.close())
  const db = await openNoSql(target, link.path)
  t.after(() => db.close())
  assert.deepEqual(await db.objects(), [{ name: 'orders', type: 'index' }])
  assert.deepEqual(forwards, ['db.invalid:9200', 'db.invalid:9200'])
  link.close()
  const socket = connect(link.path)
  const [error] = await once(socket, 'error')
  assert(error)
})

test('SSH 数据库隧道 · 未信任的网关和不匹配的跳板均无法建立连接', async (t) => {
  const { profile, options, forwards } = await fixture(t)
  const target = {
    ...profile,
    kind: 'mysql' as const,
    host: 'db.invalid',
    port: 3306,
    id: 'db',
    sshId: profile.id,
  }
  await assert.rejects(openTunnel(target, profile, { ...options, confirmHost: async () => false }), /信任/)
  await assert.rejects(openTunnel({ ...target, sshId: 'elsewhere' }, profile, options), /跳板/)
  assert.deepEqual(forwards, [])
})

test('Redis 经 SSH · 禁止覆盖已有键，保留和清除 TTL，拦截快照和 WATCH 冲突', async (t) => {
  const { profile, databases, options } = await fixture(t)
  const { server, values, expires, conflicts } = keyFixture()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  databases.set(6379, address.port)
  const target = {
    ...profile,
    kind: 'redis' as const,
    host: 'db.invalid',
    port: 6379,
    sshId: profile.id,
    id: 'cache',
  }
  const link = await openTunnel(target, profile, options)
  t.after(() => link.close())
  const db = await openNoSql(target, link.path)
  t.after(() => db.close())
  const name = '键 值'
  const write = db.redisChange!,
    read = db.redisEntry!
  await write({ name, value: '第一行\n第二行', ttl: 60 })
  const initial = await read(name)
  assert.equal(initial.value, '第一行\n第二行')
  assert.equal(initial.type, 'string')
  const deadline = expires.get(name)
  assert(deadline)
  await assert.rejects(write({ name, value: '已存在' }), /覆盖/)
  await assert.rejects(write({ name, ttl: 0, expected: initial }), /正整数/)
  await write({ name, value: '', expected: initial })
  assert.equal(values.get(name), '')
  assert.equal(expires.get(name), deadline)
  await assert.rejects(write({ name, expected: initial, remove: true }), /变化/)
  const empty = await read(name)
  conflicts.next = true
  await assert.rejects(write({ name, expected: empty, remove: true }), /未成功/)
  assert(values.has(name))
  await write({ name, expected: empty, ttl: -1 })
  assert(!expires.has(name))
  await write({ name, expected: await read(name), ttl: 180 })
  assert(expires.has(name))
  await write({ name, expected: await read(name), remove: true })
  assert(!values.has(name))
})

test('自定义内联 SSH 隧道 · 独立跳板配置转发成功且校验网关一致性', async (t) => {
  const { profile, options, databases, forwards } = await fixture(t)
  const server = createServer((req, res) => {
    assert.equal(req.headers.host, 'db.invalid:9200')
    res.end(req.url === '/' ? '{"cluster_name":"inline"}' : '[{"index":"logs"}]')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  databases.set(9200, address.port)

  const target = {
    ...profile,
    kind: 'es' as const,
    host: 'db.invalid',
    port: 9200,
    sshId: undefined,
    sshTunnel: {
      host: profile.host,
      port: profile.port,
      user: profile.user,
      password: profile.password,
    },
    id: 'es-inline',
    user: '',
    password: undefined,
  }
  const gateway = inlineGateway(target)
  const link = await openTunnel(target, gateway, options)
  t.after(() => link.close())
  const db = await openNoSql(target, link.path)
  t.after(() => db.close())
  assert.deepEqual(await db.objects(), [{ name: 'logs', type: 'index' }])
  assert.deepEqual(forwards, ['db.invalid:9200', 'db.invalid:9200'])

  // Mismatched gateway host or ID must be rejected.
  await assert.rejects(
    openTunnel(target, { ...gateway, host: 'spoofed.invalid' }, options),
    /跳板/,
  )
  await assert.rejects(openTunnel(target, { ...gateway, id: 'wrong-id' }, options), /跳板/)
})

