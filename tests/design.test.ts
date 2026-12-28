import test from 'node:test'
import assert from 'node:assert/strict'
import type { DesignChange, FilterRule } from '../src/shared/types'
import { openSql } from '../src/main/sql'
import { samples } from '../src/main/demo'

test('整表筛选 · 条件组、范围、NULL、精确字面值与分页', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  await db.query('CREATE TABLE items (id INTEGER PRIMARY KEY, code TEXT)')
  await db.query("INSERT INTO items VALUES(1, 'A%_!'), (2,'A'),(3,NULL),(4,'BA'),(5,'A%_!')")
  const opts = { table: 'items', limit: 10, offset: 0 }
  const rules: FilterRule[] = [
    { field: 'id', op: 'between', value: '2', end: '4' },
    { field: 'code', op: 'starts', value: 'A' },
  ]
  const ids = async (q: Parameters<typeof db.browse>[0]) => (await db.browse(q)).rows.map((r) => r[0])
  assert.deepEqual(await ids({ ...opts, rules }), [2])
  assert.deepEqual(await ids({ ...opts, rules, combine: 'any', search: 'A', limit: 2, offset: 2 }), [4, 5])
  assert.deepEqual(await ids({ ...opts, rules: [{ field: 'code', op: 'null', value: '' }] }), [3])
  assert.deepEqual(await ids({ ...opts, rules: [{ field: 'code', op: 'ends', value: '%_!' }] }), [1, 5])
  assert.deepEqual(await ids({ ...opts, rules: [{ field: 'code', op: 'eq', value: "' OR 1=1 --" }] }), [])
  await assert.rejects(db.browse({ ...opts, rules: [{ field: 'oops', op: 'gte', value: '1' }] }), /字段/)
  await assert.rejects(
    db.browse({ ...opts, rules: [{ field: 'id', op: 'constructor' as never, value: '1' }] }),
    /运算符/,
  )
})

test('结构设计 · 预览、增加与重命名字段、复合索引、过期计划和事务回滚', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  await db.query('CREATE TABLE sales(id INTEGER PRIMARY KEY, price REAL, code TEXT UNIQUE)')
  await db.query("INSERT INTO sales VALUES(1,10,'a'),(2,10,'b')")
  const preview = (c: DesignChange) => db.design('sales', c)
  const apply = async (c: DesignChange) => db.design('sales', c, (await preview(c)).fingerprint)
  const add = {
    op: 'addColumn',
    name: '店名',
    type: 'TEXT',
    notNull: true,
    defaultMode: 'literal',
    value: "A'BC",
    comment: '',
  } as const
  await assert.rejects(preview({ ...add, type: 'INTEGER, evil INT' }), /类型/)
  const stale = await preview(add)
  assert.equal((await db.objects())[0].columns?.length, 3)
  await db.query('ALTER TABLE sales ADD COLUMN other TEXT')
  await assert.rejects(db.design('sales', add, stale.fingerprint), /重新预览/)
  await apply(add)
  await apply({ ...add, op: 'editColumn', original: add.name, name: 'shop' })
  assert.equal((await db.query('SELECT shop FROM sales')).rows[0][0], add.value)
  const index = { op: 'addIndex' as const, name: 'ix_shop', columns: ['shop', 'price'], unique: false }
  await apply(index)
  let meta = await db.details('sales')
  assert.deepEqual(meta.indexes.find((i) => i.name === 'ix_shop')?.columns, index.columns)
  assert.ok(meta.indexes.find((i) => i.name.startsWith('sqlite_autoindex'))?.locked)
  await assert.rejects(preview({ op: 'dropColumn', original: 'shop' }), /索引/)
  await assert.rejects(apply({ ...index, op: 'editIndex', original: index.name, unique: true }), /UNIQUE/)
  assert.equal((await db.details('sales')).indexes.find((i) => i.name === index.name)?.unique, false)
  await apply({
    ...index,
    op: 'editIndex',
    original: index.name,
    name: 'ix_code',
    columns: ['price', 'code'],
    unique: true,
  })
  await apply({ op: 'dropIndex', original: 'ix_code' })
  await apply({ op: 'dropColumn', original: 'shop' })
  await assert.rejects(preview({ op: 'dropColumn', original: 'id' }), /保护/)
  assert.equal((await db.objects())[0].columns?.length, 4)
  await db.query('BEGIN')
  await assert.rejects(preview(add), /事务/)
  await db.query('ROLLBACK')
})
