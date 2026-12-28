import test from 'node:test'
import assert from 'node:assert/strict'
import { openSql } from '../src/main/sql'
import { samples } from '../src/main/demo'

test('表浏览 · 多字段筛选转义、稳定分页及排序', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  await db.query('CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, price REAL)')
  await db.importRows(
    'items',
    ['id', 'name', 'price'],
    [
      [1, 'a%_!', 5],
      [2, "two'", 2],
      [3, 'a%_!', 1],
    ],
  )
  const options = { table: 'items', limit: 2, offset: 0 }
  const page = await db.browse({ ...options, sort: 'price', desc: true })
  assert.deepEqual(page.rows, [
    [1, 'a%_!', 5],
    [2, "two'", 2],
  ])
  assert.equal(page.more, true)
  const next = await db.browse({ ...options, offset: 2, sort: 'price', desc: true })
  assert.equal(next.more, false)
  assert.equal(next.rows[0][0], 3)
  const filtered = await db.browse({ ...options, search: '%_!', field: 'name' })
  assert.deepEqual(
    filtered.rows.map((row) => row[0]),
    [1, 3],
  )
  assert.equal((await db.browse({ ...options, search: "two'" })).rows.length, 1)
  await assert.rejects(db.browse({ ...options, sort: 'missing' }), /字段/)
  await assert.rejects(db.browse({ ...options, offset: -1 }), /分页/)
})

test('表编辑 · 绑定值、默认值、生成列与复合主键，过期变更拒绝写入', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  const table = 'sales'
  const opts = { table, offset: 0, limit: 50 }
  await db.query(
    'CREATE TABLE sales(shop TEXT, id INTEGER, price REAL NOT NULL DEFAULT 1, note TEXT, total REAL GENERATED ALWAYS AS (2*price) STORED, PRIMARY KEY(shop,id))',
  )
  const { revision } = await db.browse(opts)
  const insert = { table, revision, op: 'insert' as const, fields: { shop: "文'具", id: '42' } }
  await db.writeRow(insert)
  await assert.rejects(db.writeRow(insert), /UNIQUE/)
  await assert.rejects(
    db.writeRow({ ...insert, fields: { shop: 'overflow', id: '9223372036854775808' } }),
    /64 位整数/,
  )
  await db.writeRow({ ...insert, fields: { shop: '书', id: '42' } })
  const page = await db.browse(opts)
  const original = page.rows.find((r) => r[0] === "文'具")!
  assert.equal(original[2], 1)
  assert.equal(original[3], null)
  assert(page.fields.at(-1)?.generated)
  const row = { table, revision, op: 'update' as const, original }
  await assert.rejects(db.writeRow({ ...row, fields: { shop: 'change' } }), /不能修改/)
  await assert.rejects(db.writeRow({ ...row, fields: { total: 3 } }), /不能修改/)
  await assert.rejects(db.writeRow({ ...row, fields: { price: null } }), /不能为空/)
  await db.writeRow({ ...row, fields: { price: '3.50', note: '' } })
  await assert.rejects(db.writeRow({ ...row, fields: { price: 9 } }), /记录已修改/)
  await assert.rejects(db.writeRow({ ...row, op: 'delete' }), /记录已修改/)
  const now = (await db.browse(opts)).rows.find((r) => r[0] === "文'具")!
  assert.deepEqual(now, ["文'具", 42, 3.5, '', 7])
  await db.writeRow({ ...row, op: 'delete', original: now })
  assert.deepEqual((await db.browse(opts)).rows, [['书', 42, 1, null, 2]])
  await db.query('ALTER TABLE sales ADD COLUMN status TEXT')
  await assert.rejects(db.writeRow(insert), /表结构已变更/)
})

test('表编辑 · 只读对象、用户事务与大整数', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  const opts = { table: 'x', limit: 15, offset: 0 }
  await db.query('CREATE TABLE x (id INTEGER PRIMARY KEY, v TEXT)')
  await db.query("INSERT INTO x VALUES(9223372036854775807,'old')")
  const page = await db.browse(opts)
  assert.equal(page.rows[0][0], '9223372036854775807')
  const patch = {
    table: 'x',
    revision: page.revision,
    op: 'update' as const,
    original: page.rows[0],
    fields: { v: 'new' },
  }
  await db.query('BEGIN')
  await assert.rejects(db.writeRow(patch), /事务/)
  await db.query('ROLLBACK')
  await db.writeRow(patch)
  assert.equal((await db.browse(opts)).rows[0][1], 'new')
  for (const sql of [
    'CREATE TABLE y (name TEXT)',
    'CREATE VIEW z AS SELECT * FROM x',
    'CREATE TABLE b(id INTEGER PRIMARY KEY, value BLOB)',
  ])
    await db.query(sql)
  for (const table of ['y', 'z', 'b']) {
    const view = await db.browse({ ...opts, table })
    assert(view.readonly)
    await assert.rejects(db.writeRow({ ...patch, table, revision: view.revision }), /只读|视图/)
  }
})
