import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as http } from 'node:http'
import { createServer as tcp, type Server } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { Profile } from '../src/shared/types'
import { openNoSql } from '../src/main/nosql'

async function listen(t: TestContext, server: Server, kind: 'redis' | 'es'): Promise<Profile> {
  const host = '127.0.0.1'
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  return {
    id: 'test',
    name: 'fixture',
    host,
    port: address.port,
    tls: false,
    kind,
    user: 'tester',
    password: 'test-only',
    database: kind === 'redis' ? '1' : 'logs-*',
  }
}

test('ES · Basic Auth、索引筛选、查询、长整型和请求边界', async (t) => {
  const calls: string[] = []
  const server = http(async (req, res) => {
    assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('tester:test-only').toString('base64'))
    let body = ''
    for await (const data of req) body += data
    calls.push([req.method, req.url, body].join(' ').trim())
    res.setHeader('Content-Type', 'application/json')
    switch (req.url) {
      case '/':
        return res.end('{"cluster_name":"fixture"}')
      case '/_cat/indices/logs-*?format=json&h=index&s=index':
        return res.end('[{"index":"logs-01"}]')
      case '/logs-01/_search':
        return res.end(
          '{"hits":{"hits":[{"_id":"A","_source":{"id":9007199254740993,"tag":[1,2]}},{"_id":"B","_source":{"state":true}}]}}',
        )
      case '/redirect':
        res.writeHead(302, { Location: '/secret' })
        return res.end()
      case '/missing':
        res.writeHead(404)
        return res.end('{"error":{"reason":"索引不存在"}}')
      case '/empty/_search':
        return res.end('{"hits":{"hits":[]}}')
      case '/orders/_search':
        return res.end('{"hits":{"hits":[]},"aggregations":{"sum":{"value":10}}}')
      case '/many':
        return res.end(JSON.stringify(Array.from({ length: 1001 }, (_, index) => ({ index }))))
      default:
        res.writeHead(400)
        res.end()
    }
  })
  const profile = await listen(t, server, 'es')
  const db = await openNoSql(profile)
  t.after(() => db.close())
  assert.deepEqual(await db.objects(), [{ name: 'logs-01', type: 'index' }])
  const grid = await db.query('get /logs-01/_search\r\n{"size": 2}')
  assert.equal(calls.at(-1), 'POST /logs-01/_search {"size": 2}')
  assert.deepEqual(grid.columns, ['_id', 'id', 'tag', 'state'])
  assert.deepEqual(grid.rows, [
    ['A', '9007199254740993', '[1,2]', null],
    ['B', null, null, 'true'],
  ])
  assert.deepEqual((await db.query('GET /empty/_search')).rows, [])
  assert.ok((await db.query('GET /orders/_search')).columns.includes('aggregations'))
  const large = await db.query('GET /many')
  assert.equal(large.truncated, true)
  assert.equal(large.rows.length, 1000)
  await assert.rejects(db.query('GET /missing'), /404.*索引不存在/)
  await assert.rejects(db.query('GET /redirect'), /重定向/)
  assert(!calls.includes('GET /secret'))
  const count = calls.length
  for (const text of [
    'GET //example.org',
    'GET /\\example.org',
    'GET https://example.org',
    'POST /bad\nINVALID',
    'GET /index/_doc\n{}',
    'HEAD /\n{}',
  ]) {
    await assert.rejects(db.query(text))
  }
  assert.equal(calls.length, count)
  await db.close()
  await assert.rejects(db.query('GET /'), /已关闭/)
})

// Parse the RESP2 commands sent by the real redis client, including partial TCP frames.
function redisFixture(reply: (args: string[]) => string) {
  return tcp((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length) {
        const first = buffer.indexOf('\r\n')
        if (first === -1) return
        const count = Number(buffer.toString('ascii', 1, first))
        const args: string[] = []
        let offset = first + 2
        for (let i = 0; i < count; i++) {
          const end = buffer.indexOf('\r\n', offset)
          if (end === -1) return
          const size = Number(buffer.toString('ascii', offset + 1, end))
          offset = end + 2
          if (buffer.length < offset + size + 2) return
          args.push(buffer.toString('utf8', offset, offset + size))
          offset += size + 2
        }
        buffer = buffer.subarray(offset)
        socket.write(reply(args))
      }
    })
  })
}

test('Redis · RESP2 登录、选库、游标、键类型和带引号参数', async (t) => {
  const calls: string[][] = []
  const server = redisFixture((args) => {
    calls.push(args)
    switch (args[0]) {
      case 'AUTH':
      case 'SELECT':
      case 'SET':
        return '+OK\r\n'
      case 'PING':
        return '+PONG\r\n'
      case 'GET':
        return '$-1\r\n'
      case 'SCAN':
        return args[1] === '0' ? '*2\r\n$1\r\n9\r\n*0\r\n' : '*2\r\n$1\r\n0\r\n*3\r\n+b\r\n+a\r\n+a\r\n'
      case 'TYPE':
        return args[1] === 'b' ? '+hash\r\n' : '+string\r\n'
      case 'ZRANGE':
        return '*2\r\n+a\r\n+1.5\r\n'
      case 'HSCAN':
        return '*2\r\n$1\r\n0\r\n*2\r\n+a\r\n+b\r\n'
      case 'HGETALL':
        return '*4\r\n+k1\r\n+v1\r\n+k2\r\n+v2\r\n'
      case 'DBSIZE':
        return ':9007199254740993\r\n'
      default:
        return '-ERR unknown command\r\n'
    }
  })
  const profile = await listen(t, server, 'redis')
  const db = await openNoSql(profile)
  t.after(() => db.close())
  assert.deepEqual(calls.slice(0, 3), [['AUTH', 'tester', 'test-only'], ['SELECT', '1'], ['PING']])
  assert.deepEqual(await db.objects(), [
    { name: 'a', type: 'string' },
    { name: 'b', type: 'hash' },
  ])
  assert.deepEqual((await db.query('SCAN 0')).rows, [['9', null]])
  assert.deepEqual((await db.query('HGETALL b')).rows, [
    ['k1', 'v1'],
    ['k2', 'v2'],
  ])
  assert.deepEqual((await db.query('HSCAN b 0 novalues')).rows, [
    ['0', 'a'],
    ['0', 'b'],
  ])
  assert.deepEqual((await db.query('ZRANGE rank 0 99 withscores')).rows, [['a', '1.5']])
  assert.deepEqual((await db.query('GET missing')).rows, [[null]])
  assert.deepEqual((await db.query('DBSIZE')).rows, [['9007199254740993']])
  const key = '键 "名" \n\\'
  await db.query('set ' + JSON.stringify(key) + ' \'{"note": "你好 世界"}\'')
  assert.deepEqual(calls.at(-1), ['SET', key, '{"note": "你好 世界"}'])
  await db.query('SET key ""')
  assert.deepEqual(calls.at(-1), ['SET', 'key', ''])
  await assert.rejects(db.query('NO_SUCH_COMMAND'), /unknown command/)
  const count = calls.length
  for (const text of ['GET "unterminated', "SET 'foo'bar 42", 'GET x\nGET y', ' ', 'SELECT 1', 'MULTI']) {
    await assert.rejects(db.query(text))
  }
  assert.equal(calls.length, count)
  await db.close()
  await assert.rejects(db.query('PING'), /断开/)
})

test('Redis · 拒绝错误密码后不查询且不回显密码', async (t) => {
  const calls: string[] = []
  const server = redisFixture((args) => {
    calls.push(args[0])
    return '-WRONGPASS invalid username-password pair\r\n'
  })
  const profile = await listen(t, server, 'redis')
  await assert.rejects(openNoSql({ ...profile, database: '' }), {
    message: 'Redis 验证失败，请检查用户名和密码',
  })
  assert.deepEqual(calls, ['AUTH'])
})

test('拒绝无效主机、端口及 Redis 库编号', async () => {
  const profile: Profile = {
    id: 'x',
    name: 'test',
    host: 'localhost',
    port: 6379,
    kind: 'redis',
    user: '',
    database: '-1',
    tls: false,
  }
  await assert.rejects(openNoSql(profile), /非负整数/)
  await assert.rejects(openNoSql({ ...profile, host: 'http://invalid' }), /主机/)
  await assert.rejects(openNoSql({ ...profile, port: 0 }), /端口/)
})
