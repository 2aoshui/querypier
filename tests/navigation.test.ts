import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DbObject } from '../src/shared/types'
import { SchemaCache } from '../src/renderer/SchemaCache'
import { promptPath, reportedPath } from '../src/renderer/shell-path'

test('库表缓存 · 合并并发请求，隔离连接及库，刷新重读，断开清除', async () => {
  const calls = { objects: 0, columns: 0 }
  const cache = new SchemaCache(
    {
      async objects() {
        calls.objects++
        return [{ name: 'orders', type: 'table' }]
      },
      async columns({ id, database }, name) {
        calls.columns++
        return { name, type: 'table', columns: [{ name: id + '-' + database, type: 'int' }] }
      },
    },
    () => {},
  )
  const p = { id: 'ist', database: 'shop' }
  await Promise.all([cache.load('ist', 'shop'), cache.load('ist', 'shop')])
  assert.deepEqual(calls, { objects: 1, columns: 0 })
  const results = await Promise.all([cache.get(p, 'orders'), cache.get(p, 'orders')])
  assert.equal(results[0].columns?.[0].name, 'ist-shop')
  await cache.load('ist', 'shop')
  await cache.get(p, 'orders')
  assert.deepEqual(calls, { objects: 1, columns: 1 })
  assert.equal((await cache.get({ ...p, id: 'dev' }, 'orders')).columns?.[0].name, 'dev-shop')
  assert.equal((await cache.get({ ...p, database: 'two' }, 'orders')).columns?.[0].name, 'ist-two')
  await cache.load('ist', 'shop', true)
  await cache.get(p, 'orders')
  assert.deepEqual(calls, { objects: 4, columns: 4 })
  cache.clear('ist')
  await cache.get(p, 'orders')
  await cache.get({ ...p, id: 'dev' }, 'orders')
  assert.deepEqual(calls, { objects: 5, columns: 5 })
})
test('库表缓存 · 迟到的旧响应不能覆盖刷新结果，失败可以重试，过期重新加载', async () => {
  let n = 0
  const output: string[] = []
  let complete!: (list: DbObject[]) => void
  const cache = new SchemaCache(
    {
      objects: async () => {
        if (++n === 1)
          return new Promise<DbObject[]>((r) => {
            complete = r
          })
        if (n === 3) throw Error('offline')
        return [{ name: 'current', type: 'table' }]
      },
      columns: async () => {
        throw Error('unused')
      },
    },
    (_, items) => output.push(items[0].name),
    0,
  )
  const late = cache.load('a', 'db')
  await cache.load('a', 'db', true)
  complete([{ name: 'stale', type: 'view' }])
  await late
  await assert.rejects(cache.load('a', 'db'), /offline/)
  await cache.load('a', 'db')
  assert.deepEqual(output, ['current', 'current'])
})
test('MySQL 重连使旧库表缓存过期，并保留触发重连的请求', async () => {
  let calls = 0
  const cache = new SchemaCache(
    {
      async objects() {
        calls++
        return [{ name: 'orders', type: 'table', columns: [] }]
      },
      async columns() {
        throw Error('unused')
      },
    },
    () => {},
  )
  await cache.load('id', 'old')
  const pending = cache.get({ id: 'id', database: 'new' }, 'orders')
  cache.expire('id')
  assert.equal((await pending).name, 'orders')
  await cache.load('id', 'new')
  await cache.load('id', 'old')
  assert.equal(calls, 3)
})
test('终端目录 · 标准提示符、中文和空格、OSC 7/633/1337、失败命令和非法路径', () => {
  assert.equal(promptPath('root@demo:/etc/nginx/conf.d# '), '/etc/nginx/conf.d')
  assert.equal(promptPath('dev@box:~/日志 文件$ '), '~/日志 文件')
  assert.equal(promptPath('[user@box ~]$ '), '~')
  assert.equal(promptPath('dev@box:~$ cd /bad'), undefined)
  assert.equal(promptPath('bash: cd: /bad: No such file or directory'), undefined)
  assert.equal(reportedPath(7, 'file://dev/a%20b/%E6%B5%8B%E8%AF%95'), '/a b/测试')
  assert.equal(reportedPath(1337, 'CurrentDir=/etc/nginx'), '/etc/nginx')
  assert.equal(reportedPath(633, 'P;Cwd=/var/log'), '/var/log')
  assert.equal(reportedPath(7, 'file://demo/xx%00'), undefined)
  assert.equal(reportedPath(7, 'file:///a/../x'), undefined)
  assert.equal(reportedPath(7, 'file:///bad%'), undefined)
})
