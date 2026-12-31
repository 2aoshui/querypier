import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import type { Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createServer } from 'mysql2'
import { openTunnel } from '../src/main/tunnel'
import { createWorker } from '../src/main/worker'
import type { Grid, Profile, StatementResult } from '../src/shared/types'
import { fixture } from './ssh-fixture'

// Real mysql2 protocol over loopback. Drop the socket at specific command
// boundaries so a retry of a statement with a lost reply is observable.
async function mysqlFixture(t: TestContext, viaSsh = false) {
  const workerPath = resolve('dist/data.cjs')
  if (!existsSync(workerPath)) execFileSync(process.execPath, [resolve('scripts/build.mjs')])
  const dir = await mkdtemp(join(tmpdir(), 'pier-mysql-'))
  const events = new EventEmitter()
  const states: boolean[] = []
  const pool = createWorker(dir, {
    workerPath,
    onMysqlState(id, online) {
      assert.equal(id, 'mysql')
      states.push(online)
      events.emit(online ? 'restored' : 'lost')
    },
  })
  const log: string[][] = []
  const sockets: Socket[] = []
  const fault = { ping: false, handshake: false, pausePing: false }
  const server = createServer((client) => {
    const socket = (client as unknown as { stream: Socket }).stream
    sockets.push(socket)
    client.on('error', () => {})
    if (fault.handshake) return socket.destroy()
    const commands: string[] = []
    log.push(commands)
    let status = 2
    let db = ''
    const ok = client.writeOk.bind(client)
    client.writeOk = () => {
      ok({ serverStatus: status })
      client.sequenceId = 0
    }
    const eof = client.writeEof.bind(client)
    client.writeEof = () => eof(0, status)
    client.serverHandshake({
      protocolVersion: 10,
      serverVersion: '8.0.36',
      connectionId: sockets.length,
      capabilityFlags: 0x88201,
      characterSet: 45,
      statusFlags: status,
    })
    client.on('ping', () => {
      commands.push('PING')
      if (fault.ping) {
        fault.ping = false
        socket.destroy()
      } else if (fault.pausePing) events.emit('paused', () => client.writeOk())
      else client.writeOk()
    })
    function query(sql: string) {
      commands.push(sql)
      if (sql === 'UPDATE lost_reply') return socket.destroy()
      if (sql === 'INVALID') {
        client.writeError({ message: 'syntax error', code: 1064 })
        client.sequenceId = 0
        return
      }
      if (sql === 'START TRANSACTION') status = 3
      if (sql === 'SET autocommit=0') status = 0
      if (sql.startsWith('USE ')) db = sql.slice(5, -1)
      if (sql.startsWith('SELECT')) {
        client.writeTextResult(
          [{ db }],
          [
            {
              name: 'db',
              orgName: '',
              catalog: 'def',
              schema: '',
              table: '',
              orgTable: '',
              characterSet: 45,
              columnType: 253,
              columnLength: 64,
              flags: 0,
              decimals: 0,
            },
          ],
        )
        client.sequenceId = 0
      } else client.writeOk()
    }
    client.on('query', query)
    client.on('stmt_prepare', query) // mysql2 dispatches SET here.
  })
  const listener = (server as unknown as { _server: Server })._server
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(async () => {
    for (const socket of sockets) socket.destroy()
    listener.close()
    await pool.stop()
    await rm(dir, { recursive: true, force: true })
  })
  const address = listener.address()
  assert(address && typeof address === 'object')
  const profile: Profile = {
    kind: 'mysql',
    id: 'mysql',
    name: 'loopback',
    host: '127.0.0.1',
    port: address.port,
    user: 'test',
    database: '',
    tls: false,
    sslMode: 'disabled',
  }
  const ssh = viaSsh ? await fixture(t) : undefined
  if (ssh) {
    ssh.databases.set(3306, address.port)
    Object.assign(profile, { host: 'db.invalid', port: 3306, sshId: ssh.profile.id })
    const link = await openTunnel(profile, ssh.profile, ssh.options)
    t.after(() => link.close())
    await pool.call('connect', profile, link.path)
  } else await pool.call('connect', profile)
  const target = { id: profile.id, database: 'demo' }
  const query = (sql: string, task?: string) => pool.call<Grid>('query', target, sql, task)
  const script = (sql: string[]) => pool.call<StatementResult[]>('runScript', target, sql)
  async function drop() {
    const lost = once(events, 'lost')
    sockets.at(-1)!.destroy()
    await lost
  }
  return { query, script, drop, events, fault, log, states, ssh, pool }
}

test('MySQL 空闲断开后原标签直接执行整段脚本，重选数据库且不在语句间探测', { timeout: 8000 }, async (t) => {
  const { query, script, drop, states, log } = await mysqlFixture(t)
  assert.deepEqual((await query('SELECT DATABASE()')).rows, [['demo']])
  await drop()
  assert.deepEqual(states, [false])
  const statements = ["SET @uat_target = ''", 'START TRANSACTION', 'UPDATE items', 'COMMIT']
  const results = await script(statements)
  assert.equal(results.filter((r) => !!r.grid).length, statements.length)
  assert.deepEqual(log[1], ['PING', 'SELECT DATABASE() AS db', 'DO 0', 'USE `demo`', ...statements])
  assert.deepEqual(states, [false, true])
})

test('MySQL 执行前探测发现断开，两个排队任务只重连一次，语法错误不重连', { timeout: 8000 }, async (t) => {
  const { query, fault, log, states } = await mysqlFixture(t)
  fault.ping = true
  await Promise.all([query('UPDATE a'), query('UPDATE b')])
  await assert.rejects(query('INVALID'), /syntax error/)
  await query('UPDATE c')
  assert.deepEqual(
    log.flat().filter((s) => s.startsWith('UPDATE')),
    ['UPDATE a', 'UPDATE b', 'UPDATE c'],
  )
  assert.equal(log.length, 2)
  assert.deepEqual(states, [false, true])
})

test('MySQL 写入丢失响应立即停止，绝不重放，下一次操作可恢复', { timeout: 8000 }, async (t) => {
  const { script, query, log } = await mysqlFixture(t)
  const results = await script(['SET @n=1', 'UPDATE lost_reply', 'DELETE FROM items'])
  assert.equal(results.length, 2)
  assert.match(results[1].error ?? '', /结果未确认/)
  assert.equal(log.length, 1)
  assert.deepEqual((await query('SELECT DATABASE()')).rows, [['demo']])
  assert.equal(log.flat().filter((sql) => sql === 'UPDATE lost_reply').length, 1)
  assert(!log.flat().includes('DELETE FROM items'))
})

test('MySQL 事务或手动提交会话断开后禁止在新连接上接着写入', { timeout: 8000 }, async (t) => {
  const { query, drop, log } = await mysqlFixture(t)
  for (const sql of ['START TRANSACTION', 'SET autocommit=0']) {
    await query(sql)
    await drop()
    await Promise.all([
      assert.rejects(query('UPDATE unsafe'), /事务.*未执行/),
      assert.rejects(query('UPDATE queued'), /事务.*未执行/),
    ])
    await query('SELECT DATABASE()')
  }
  assert(!log.flat().includes('UPDATE unsafe'))
  assert(!log.flat().includes('UPDATE queued'))
})

test('MySQL 重连失败后可再次尝试，取消探测中的任务不会执行用户 SQL', { timeout: 8000 }, async (t) => {
  const { query, drop, log, events, fault, pool } = await mysqlFixture(t)
  await query('SELECT DATABASE()')
  await drop()
  fault.handshake = true
  await assert.rejects(query('UPDATE unsafe'), /重连失败.*未执行/)
  fault.handshake = false
  await query('SELECT DATABASE()')
  fault.pausePing = true
  const paused = once(events, 'paused')
  const failure = assert.rejects(query('UPDATE unsafe', 'cancel'), /停止|取消/)
  const [release] = await paused
  await pool.call('cancelTask', 'cancel')
  release()
  await failure
  assert(!log.flat().includes('UPDATE unsafe'))
})

test('MySQL 经 SSH 断开转发通道或跳板后仍使用原隧道配置', { timeout: 12000 }, async (t) => {
  const { query, drop, events, ssh } = await mysqlFixture(t, true)
  await query('SELECT DATABASE()')
  await drop()
  assert.deepEqual((await query('SELECT DATABASE()')).rows, [['demo']])
  const lost = once(events, 'lost')
  ssh!.dropConnections()
  await lost
  assert.deepEqual((await query('SELECT DATABASE()')).rows, [['demo']])
  assert.deepEqual(ssh!.forwards, Array(3).fill('db.invalid:3306'))
})

test('MySQL 手动断开打断未完成的探测，不再自动连接', { timeout: 8000 }, async (t) => {
  const { query, events, fault, pool, log, states } = await mysqlFixture(t)
  fault.pausePing = true
  const paused = once(events, 'paused')
  const pending = assert.rejects(query('UPDATE unsafe'), /停止|取消/)
  await paused
  await pool.call('disconnect', 'mysql')
  await pending
  await assert.rejects(query('SELECT DATABASE()'), /连接已关闭/)
  assert.deepEqual(states, [])
  assert.equal(log.length, 1)
  assert(!log.flat().includes('UPDATE unsafe'))
})
