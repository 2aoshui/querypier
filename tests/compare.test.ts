import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { samples } from '../src/main/demo'
import { openSql, syncSql } from '../src/main/sql'
import { MySQL, type Column, type Table } from '../src/main/sqlDriver'
import { syncBatch } from '../src/main/sqlSync'

async function database(t: TestContext) {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  return db
}

test('全库结构比对 · 读取最新两端目录，识别仅一端有表、定义差异及同名视图', async (t) => {
  const src = await database(t)
  const dst = await database(t)
  assert.deepEqual((await syncSql(src, dst, { all: true }, 'schema')).comparison, [])
  for (const db of [src, dst]) {
    await db.query('CREATE TABLE matches(id INTEGER PRIMARY KEY)')
    await db.query('CREATE VIEW ignored AS SELECT id FROM matches')
  }
  await src.query('CREATE TABLE source_only(id INTEGER PRIMARY KEY)')
  await src.query('CREATE TABLE manual(id INTEGER, n INTEGER GENERATED ALWAYS AS (id + 1))')
  await dst.query('CREATE TABLE target_only(id INTEGER PRIMARY KEY)')
  await src.query('CREATE TABLE altered(id INTEGER PRIMARY KEY, value TEXT DEFAULT 1)')
  await dst.query('CREATE TABLE altered(value TEXT DEFAULT 2, id INTEGER PRIMARY KEY, local TEXT)')
  await src.query('CREATE TABLE conflict(id INTEGER)')
  await dst.query('CREATE VIEW conflict AS SELECT 1')
  const before = await dst.objects()
  const result = await syncSql(src, dst, { all: true }, 'schema')
  assert.equal(result.fingerprint, '')
  assert.equal(result.changes, 0)
  const byName = Object.fromEntries(result.comparison!.map((item) => [item.name, item]))
  assert.equal(result.comparison!.length, 6)
  assert.equal(byName.matches.status, 'same')
  assert.equal(byName.source_only.status, 'sourceOnly')
  assert.equal(byName.source_only.changes, 1)
  assert.equal(byName.manual.status, 'sourceOnly')
  assert.equal(byName.manual.changes, 0)
  assert.match(byName.manual.details[0], /生成列/)
  assert.equal(byName.target_only.status, 'targetOnly')
  assert.equal(byName.target_only.changes, 0)
  assert.equal(byName.altered.status, 'different')
  assert.equal(byName.altered.changes, 0)
  assert.match(byName.altered.details.join(' '), /默认值.*1.*2.*local.*顺序/)
  assert.equal(byName.conflict.status, 'error')
  assert.match(byName.conflict.summary, /视图/)
  await assert.rejects(syncSql(src, dst, { all: true }, 'schema', 'fake'), /仅供预览/)
  assert.deepEqual(await dst.objects(), before)
})

test('全库数据比对 · 目标独有记录计入差异，缺表、无主键或超限不影响其他表', async (t) => {
  const src = await database(t)
  const dst = await database(t)
  for (const db of [src, dst]) {
    await db.query('CREATE TABLE no_key(value TEXT)')
    for (const name of ['identical', 'local', 'oversize', 'remote'])
      await db.query('CREATE TABLE ' + name + '(id INTEGER PRIMARY KEY)')
  }
  await src.query('CREATE TABLE missing(id INTEGER PRIMARY KEY)')
  await src.query('INSERT INTO remote VALUES (1)')
  await dst.query('INSERT INTO local VALUES (2)')
  await src.query(
    'WITH RECURSIVE r(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM r WHERE x<10001) INSERT INTO oversize SELECT x FROM r',
  )
  const result = await syncSql(src, dst, { all: true }, 'data')
  const byName = Object.fromEntries(result.comparison!.map((item) => [item.name, item]))
  assert.equal(byName.identical.status, 'same')
  assert.equal(byName.local.status, 'different')
  assert.equal(byName.local.changes, 0)
  assert.match(byName.local.summary, /目标独有 1 行/)
  assert.equal(byName.missing.status, 'sourceOnly')
  assert.equal(byName.missing.changes, 0)
  assert.equal(byName.no_key.status, 'error')
  assert.match(byName.no_key.summary, /主键/)
  assert.equal(byName.oversize.status, 'error')
  assert.match(byName.oversize.summary, /上限/)
  assert.equal(byName.remote.status, 'different')
  assert.equal(byName.remote.changes, 1)
  await assert.rejects(syncSql(src, dst, { all: true }, 'data', result.fingerprint), /仅供预览/)
  assert.deepEqual((await dst.query('SELECT * FROM remote')).rows, [])
})

test('MySQL 整库和多选结构比对 · 每端只读一次目录，不执行批量 DDL', async () => {
  const id: Column = {
    name: 'id',
    type: 'int',
    pk: 1,
    notNull: true,
    defaultValue: null,
    extra: '',
    collation: '',
  }
  const tables: Table[] = Array.from({ length: 237 }, (_, i) => ({
    name: 'item_' + i,
    type: 'table',
    engine: 'InnoDB',
    columns: [id],
  }))
  let catalogs = 0
  let writes = 0
  function mysql(selected: string, list: Table[]): MySQL {
    return Object.assign(Object.create(MySQL.prototype), {
      kind: 'mysql',
      selected,
      async catalog() {
        catalogs++
        return list
      },
      async execute() {
        writes++
      },
    })
  }
  const src = mysql('src', tables)
  const dst = mysql('dst', [{ ...tables[0], engine: 'MyISAM' }, ...tables.slice(1, -1)])
  const identities = ['src', 'dst']
  const all = await syncBatch(src, dst, { all: true }, 'schema', identities)
  assert.equal(catalogs, 2)
  assert.equal(all.comparison?.length, 237)
  assert.equal(all.comparison?.[0].status, 'error')
  assert.equal(all.comparison?.[1].status, 'same')
  assert.equal(all.comparison?.at(-1)?.status, 'sourceOnly')
  const names = ['item_236', 'item_1']
  const selected = await syncBatch(src, dst, names, 'schema', identities)
  assert.deepEqual(
    selected.comparison?.map((item) => item.name),
    names,
  )
  assert.match(selected.comparison![0].details[0], /CREATE TABLE/)
  assert.equal(selected.fingerprint, '')
  await assert.rejects(syncBatch(src, dst, names, 'schema', identities, 'fake'), /仅供预览/)
  await assert.rejects(syncBatch(src, dst, { all: true }, 'schema', identities, ''), /仅供预览/)
  assert.equal(catalogs, 4)
  assert.equal(writes, 0)
})
