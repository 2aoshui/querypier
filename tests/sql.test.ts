import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openSql, syncSql, type SqlSession } from '../src/main/sql'
import type { Profile } from '../src/shared/types'

const profile: Profile = {
  id: 'test',
  name: '测试',
  host: '',
  port: 0,
  kind: 'sqlite',
  user: '',
  database: '',
  tls: false,
}

async function database(t: TestContext) {
  const db = await openSql(profile, ':memory:')
  t.after(() => db.close())
  return db
}

async function apply(src: SqlSession, dst: SqlSession, table: string, mode: 'schema' | 'data') {
  const plan = await syncSql(src, dst, table, mode)
  await syncSql(src, dst, table, mode, plan.fingerprint)
  return plan
}

test('查询保留重名列、大整数、空值，超出一千行时明确标记', async (t) => {
  const db = await database(t)
  assert.deepEqual(await db.query('SELECT 1 x, NULL x, 9223372036854775807 n, 0x10 h;  -- hello'), {
    columns: ['x', 'x', 'n', 'h'],
    rows: [[1, null, '9223372036854775807', 16]],
  })
  const result = await db.query(
    'WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r WHERE x<1001) SELECT x FROM r',
  )
  assert.equal(result.rows.length, 1000)
  assert.equal(result.truncated, true)
  await assert.rejects(db.query('CREATE TABLE hmm(v); SELECT 1'), /一条 SQL/)
  await assert.rejects(db.query('-- only a comment'), /可执行/)
  assert.deepEqual(await db.objects(), [])
})

test('浏览表、视图与主键，使用带特殊字符的标识符和参数导入', async (t) => {
  const db = await database(t)
  await db.query(
    'CREATE TABLE "item`list" ("a b" INTEGER PRIMARY KEY, val TEXT, derived TEXT AS (lower(val)))',
  )
  await db.query('CREATE VIEW v AS SELECT val FROM "item`list"')
  const objects = await db.objects()
  assert.deepEqual(
    objects.map((o) => [o.name, o.type]),
    [
      ['item`list', 'table'],
      ['v', 'view'],
    ],
  )
  assert.equal(objects[0].columns?.[0].primary, true)
  assert.equal(
    await db.importRows(
      'item`list',
      ['a b', 'val'],
      [
        [1, "a'b,中文\n第二行"],
        [2, null],
      ],
    ),
    2,
  )
  assert.deepEqual((await db.query('SELECT * FROM v')).rows, [["a'b,中文\n第二行"], [null]])
  await assert.rejects(db.importRows('item`list', ['derived'], [['x']]), /可写字段/)
  await assert.rejects(db.importRows('v', ['val'], [['x']]), /目标表/)
})

test('导入遇到重复键整体回滚，不干扰编辑器已打开的事务', async (t) => {
  const db = await database(t)
  await db.query('CREATE TABLE t(id INTEGER PRIMARY KEY ON CONFLICT REPLACE)')
  await assert.rejects(db.importRows('t', ['id'], [[1], [1]]), /UNIQUE/)
  assert.deepEqual((await db.query('SELECT * FROM t')).rows, [])
  await db.query('BEGIN')
  await db.query('INSERT INTO t VALUES (2)')
  await assert.rejects(db.importRows('t', ['id'], [[3]]), /事务/)
  await db.query('ROLLBACK')
  assert.deepEqual((await db.query('SELECT * FROM t')).rows, [])
})

test('结构预览不写入，按预览建表与补列，保留已有目标列', async (t) => {
  const src = await database(t)
  const dst = await database(t)
  await src.query("CREATE TABLE t(id INTEGER PRIMARY KEY, note TEXT DEFAULT 'a''b')")
  const preview = await syncSql(src, dst, 't', 'schema')
  assert.equal(preview.changes, 1)
  assert.deepEqual(await dst.objects(), [])
  await syncSql(src, dst, 't', 'schema', preview.fingerprint)
  await dst.query('ALTER TABLE t ADD COLUMN local_value TEXT')
  await dst.query("INSERT INTO t(id, local_value) VALUES (3, 'custom')")
  await src.query('ALTER TABLE t ADD COLUMN amount REAL NOT NULL DEFAULT 0')
  assert.equal((await apply(src, dst, 't', 'schema')).changes, 1)
  assert.deepEqual((await dst.query('SELECT * FROM t')).rows, [[3, "a'b", 'custom', 0]])
  assert.equal((await syncSql(src, dst, 't', 'schema')).changes, 0)
})

test('复合主键按字段名对齐，同步前校验双方快照，且保留目标独有行', async (t) => {
  const src = await database(t)
  const dst = await database(t)
  await src.query('CREATE TABLE t(a TEXT, b INTEGER, note TEXT, PRIMARY KEY (b,a))')
  await dst.query('CREATE TABLE t(b INTEGER, note TEXT, a TEXT, PRIMARY KEY (b,a))')
  const fields = ['a', 'b', 'note']
  await src.importRows('t', fields, [
    ['sh', 1, 'new'],
    ['hz', 1, null],
  ])
  await dst.importRows('t', fields, [
    ['sh', 1, 'old'],
    ['zz', 1, 'keep'],
  ])
  const plan = await syncSql(src, dst, 't', 'data')
  assert.equal(plan.changes, 2)
  await dst.query("UPDATE t SET note='changed' WHERE a='sh'")
  await assert.rejects(syncSql(src, dst, 't', 'data', plan.fingerprint), /重新预览/)
  const plan2 = await syncSql(src, dst, 't', 'data')
  await src.query("UPDATE t SET note='fresh' WHERE a='sh'")
  await assert.rejects(syncSql(src, dst, 't', 'data', plan2.fingerprint), /重新预览/)
  assert.equal((await apply(src, dst, 't', 'data')).changes, 2)
  assert.deepEqual((await dst.query('SELECT a,b,note FROM t ORDER BY a')).rows, [
    ['hz', 1, null],
    ['sh', 1, 'fresh'],
    ['zz', 1, 'keep'],
  ])
  assert.equal((await syncSql(src, dst, 't', 'data')).changes, 0)
})

test('数据同步遇到约束冲突回滚，并拒绝同一连接、无主键或二进制数据', async (t) => {
  const src = await database(t)
  const dst = await database(t)
  await src.query('CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT)')
  await dst.query('CREATE TABLE t(id INTEGER PRIMARY KEY,v TEXT UNIQUE)')
  await src.importRows(
    't',
    ['id', 'v'],
    [
      [1, 'a'],
      [2, 'a'],
    ],
  )
  await assert.rejects(apply(src, dst, 't', 'data'), /UNIQUE/)
  assert.deepEqual((await dst.query('SELECT * FROM t')).rows, [])
  await assert.rejects(syncSql(src, src, 't', 'data'), /不同/)
  await src.query("UPDATE t SET v=X'FF' WHERE id=1")
  await assert.rejects(syncSql(src, dst, 't', 'data'), /二进制/)
  await src.query('CREATE TABLE k(v TEXT)')
  await apply(src, dst, 'k', 'schema')
  await assert.rejects(syncSql(src, dst, 'k', 'data'), /主键/)
})

test('批量同步 · 合并预览，逐表复核源和目标，成功后保持幂等', async (t) => {
  const src = await database(t),
    dst = await database(t)
  const tables = ['first', 'second']
  for (const table of tables) {
    await src.query('CREATE TABLE ' + table + '(id INTEGER PRIMARY KEY,v TEXT)')
    await src.query('INSERT INTO ' + table + " VALUES(1,'new')")
  }
  await assert.rejects(syncSql(src, dst, [], 'data'), /至少/)
  await assert.rejects(syncSql(src, dst, ['first', 'first'], 'data'), /重复/)
  const schema = await syncSql(src, dst, tables, 'schema')
  assert.equal(schema.changes, 2)
  assert.deepEqual(await dst.objects(), [])
  await syncSql(src, dst, tables, 'schema', schema.fingerprint)
  assert.equal((await dst.objects()).length, 2)
  const preview = await syncSql(src, dst, tables, 'data')
  assert.equal(preview.changes, 2)
  assert(preview.details.some((d) => d.includes('second')))
  await assert.rejects(syncSql(src, dst, [...tables].reverse(), 'data', preview.fingerprint), /重新预览/)
  await src.query("UPDATE second SET v='edited'")
  await assert.rejects(syncSql(src, dst, tables, 'data', preview.fingerprint), /重新预览/)
  assert.deepEqual((await dst.query('SELECT * FROM first')).rows, [])
  await dst.query("INSERT INTO first VALUES(2,'local')")
  const current = await syncSql(src, dst, tables, 'data')
  await syncSql(src, dst, tables, 'data', current.fingerprint)
  assert.deepEqual((await dst.query('SELECT * FROM first ORDER BY id')).rows, [
    [1, 'new'],
    [2, 'local'],
  ])
  assert.deepEqual((await dst.query('SELECT * FROM second')).rows, [[1, 'edited']])
  assert.equal((await syncSql(src, dst, tables, 'data')).changes, 0)
})
test('多表同步 · 后一张表违反约束或触发器修改前表时回滚整批', async (t) => {
  const src = await database(t),
    dst = await database(t)
  const tables = ['stock', 'sale']
  for (const table of tables) {
    await src.query('CREATE TABLE ' + table + '(id INTEGER PRIMARY KEY,v INTEGER)')
    await dst.query('CREATE TABLE ' + table + '(id INTEGER PRIMARY KEY,v INTEGER CHECK(v>0))')
    await src.query('INSERT INTO ' + table + ' VALUES(1,10)')
  }
  await src.query('UPDATE sale SET v=-1')
  async function verifyRollback(pattern: RegExp) {
    const plan = await syncSql(src, dst, tables, 'data')
    await assert.rejects(syncSql(src, dst, tables, 'data', plan.fingerprint), pattern)
    for (const name of tables) assert.deepEqual((await dst.query('SELECT * FROM ' + name)).rows, [])
  }
  await verifyRollback(/sale.*CHECK/)
  await src.query('UPDATE sale SET v=10')
  await dst.query('CREATE TRIGGER mutate AFTER INSERT ON sale BEGIN UPDATE stock SET v=2; END')
  await verifyRollback(/stock.*差异/)
})

test('多表同步 · 触发器删除/篡改目标独有行或改动零变更表时整批回滚，范围仅限选中表', async (t) => {
  // 1. Trigger on b deletes target-only row id=2 from a.
  {
    const src = await database(t),
      dst = await database(t)
    for (const table of ['a', 'b']) {
      await src.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await dst.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await src.query(`INSERT INTO ${table} VALUES(1, 'src')`)
    }
    await dst.query("INSERT INTO a VALUES(2, 'dst-only')")
    await dst.query('CREATE TRIGGER del_only AFTER INSERT ON b BEGIN DELETE FROM a WHERE id=2; END')
    const plan = await syncSql(src, dst, ['a', 'b'], 'data')
    assert.ok(plan.details.some((d) => d.includes('保留目标独有 1 行')))
    await assert.rejects(syncSql(src, dst, ['a', 'b'], 'data', plan.fingerprint), /a.*差异/)
    assert.deepEqual((await dst.query('SELECT * FROM a ORDER BY id')).rows, [[2, 'dst-only']])
    assert.deepEqual((await dst.query('SELECT * FROM b ORDER BY id')).rows, [])
  }
  // 2. Trigger on b mutates target-only row id=2 in a.
  {
    const src = await database(t),
      dst = await database(t)
    for (const table of ['a', 'b']) {
      await src.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await dst.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await src.query(`INSERT INTO ${table} VALUES(1, 'src')`)
    }
    await dst.query("INSERT INTO a VALUES(2, 'dst-only')")
    await dst.query("CREATE TRIGGER mod_only AFTER INSERT ON b BEGIN UPDATE a SET v='tampered' WHERE id=2; END")
    const plan = await syncSql(src, dst, ['a', 'b'], 'data')
    await assert.rejects(syncSql(src, dst, ['a', 'b'], 'data', plan.fingerprint), /a.*差异/)
    assert.deepEqual((await dst.query('SELECT * FROM a ORDER BY id')).rows, [[2, 'dst-only']])
  }
  // 3. Trigger on b inserts unexpected row into zero-change selected table c.
  {
    const src = await database(t),
      dst = await database(t)
    for (const table of ['c', 'b']) {
      await src.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await dst.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
    }
    await src.query("INSERT INTO c VALUES(1, 'same')")
    await dst.query("INSERT INTO c VALUES(1, 'same')")
    await src.query("INSERT INTO b VALUES(1, 'new')")
    await dst.query("CREATE TRIGGER extra_c AFTER INSERT ON b BEGIN INSERT INTO c VALUES(99, 'unexpected'); END")
    const plan = await syncSql(src, dst, ['c', 'b'], 'data')
    await assert.rejects(syncSql(src, dst, ['c', 'b'], 'data', plan.fingerprint), /c.*差异/)
    assert.deepEqual((await dst.query('SELECT * FROM c ORDER BY id')).rows, [[1, 'same']])
    assert.deepEqual((await dst.query('SELECT * FROM b ORDER BY id')).rows, [])
  }
  // 4. Trigger modifying an unselected audit table does not break selected-table sync; normal sync keeps target-only rows.
  {
    const src = await database(t),
      dst = await database(t)
    for (const table of ['a', 'b']) {
      await src.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await dst.query(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`)
      await src.query(`INSERT INTO ${table} VALUES(1, 'src')`)
    }
    await dst.query('CREATE TABLE audit(id INTEGER PRIMARY KEY, note TEXT)')
    await dst.query("INSERT INTO a VALUES(2, 'dst-only')")
    await dst.query("CREATE TRIGGER log_b AFTER INSERT ON b BEGIN INSERT INTO audit VALUES(1, 'ok'); END")
    const plan = await syncSql(src, dst, ['a', 'b'], 'data')
    await syncSql(src, dst, ['a', 'b'], 'data', plan.fingerprint)
    assert.deepEqual((await dst.query('SELECT * FROM a ORDER BY id')).rows, [
      [1, 'src'],
      [2, 'dst-only'],
    ])
    assert.deepEqual((await dst.query('SELECT * FROM audit')).rows, [[1, 'ok']])
  }
})
