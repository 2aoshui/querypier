import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openSql } from '../src/main/sql'
import { samples } from '../src/main/demo'
import { parseImport } from '../src/main/files'
import type { TableChange } from '../src/shared/types'
import { inspect } from '../src/renderer/model'

test('新建表、核对库和行数、清空回滚、保留原表及索引', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  const db2 = await openSql(samples[1], ':memory:')
  t.after(() => Promise.all([db.close(), db2.close()]))
  const create: TableChange = {
    op: 'create',
    name: '新表',
    columns: [
      { name: 'id', type: 'INTEGER', notNull: true, primary: true, auto: true },
      { name: '内容', type: 'TEXT', notNull: false, primary: false, auto: false },
    ],
  }
  const plan = await db.changeTable(create)
  assert.equal((await db.objects()).length, 0)
  await assert.rejects(db2.changeTable(create, plan.fingerprint), /变化/)
  await assert.rejects(db.changeTable({ ...create, columns: [create.columns[0], create.columns[0]] }), /重复/)
  await assert.rejects(
    db.changeTable({ ...create, columns: [{ ...create.columns[0], type: 'INTEGER); --' }] }),
    /类型/,
  )
  await db.changeTable(create, plan.fingerprint)
  await assert.rejects(db.changeTable(create), /占用/)
  await db.query('CREATE INDEX ix_text ON 新表(内容)')
  await db.query("INSERT INTO 新表(内容) VALUES('A'),('B')")
  await db.query('CREATE VIEW 只读 AS SELECT * FROM 新表')
  await assert.rejects(db.changeTable({ op: 'clear', name: '只读' }), /目标表/)
  const clear = { op: 'clear', name: '新表' } as const
  const preview = await db.changeTable(clear)
  assert.equal(preview.rowCount, '2')
  await db.query("INSERT INTO 新表(内容) VALUES('C')")
  await assert.rejects(db.changeTable(clear, preview.fingerprint), /变化/)
  await db.query('CREATE TRIGGER skip BEFORE DELETE ON 新表 WHEN OLD.id=1 BEGIN SELECT RAISE(IGNORE); END')
  const second = await db.changeTable(clear)
  await assert.rejects(db.changeTable(clear, second.fingerprint), /不符/)
  assert.equal((await db.query('SELECT * FROM 新表')).rows.length, 3)
  await db.query('DROP TRIGGER skip')
  await db.changeTable(clear, (await db.changeTable(clear)).fingerprint)
  assert.equal((await db.query('SELECT * FROM 新表')).rows.length, 0)
  assert.equal((await db.details('新表')).indexes[0].name, 'ix_text')
  await db.query('INSERT INTO 新表 DEFAULT VALUES')
  assert.equal((await db.query('SELECT id FROM 新表')).rows[0][0], 4)
})

test('右键整表导出 · 超过结果上限、CSV 公式、JSON、SQL 索引、视图和覆盖保护', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'pier-export-'))
  const file = join(folder, 'data.db')
  const db = await openSql(samples[0], file)
  t.after(async () => {
    await db.close()
    await rm(folder, { recursive: true, force: true })
  })
  await db.query('CREATE TABLE report (id INTEGER PRIMARY KEY, text TEXT, optional TEXT)')
  await db.query('CREATE INDEX ix_report ON report(text)')
  await db.query(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2100) INSERT INTO report SELECT i,'=hello '||i,NULL FROM n",
  )
  await db.query('CREATE VIEW v_report AS SELECT id FROM report')
  for (const fmt of ['csv', 'json', 'sql'] as const) {
    const path = join(folder, 'out.' + fmt)
    const count = await db.exportTable('report', fmt, path)
    const data = await readFile(path, 'utf8')
    if (fmt === 'sql') {
      assert.match(data, /CREATE TABLE report/)
      assert.match(data, /CREATE INDEX ix_report/)
      assert.doesNotMatch(data, /INSERT/)
    } else {
      assert.equal(count, 2100)
      const rows = parseImport(data, fmt).rows
      assert.equal(rows.length, 2100)
      assert.equal(rows[0][1], fmt === 'csv' ? "'=hello 1" : '=hello 1')
      assert.equal(rows.at(-1)?.[2], null)
    }
  }
  assert.equal(await db.exportTable('v_report', 'json', join(folder, 'view.json')), 2100)
  await assert.rejects(db.exportTable('report', 'sql', file), /覆盖/)
  const existing = join(folder, 'keep.json')
  await writeFile(existing, 'original')
  await db.query('CREATE VIEW bad AS SELECT 1e999 AS n')
  await assert.rejects(db.exportTable('bad', 'json', existing), /无法导出/)
  assert.equal(await readFile(existing, 'utf8'), 'original')
})

test('双击查询 · 复合主键顺序、字段转义、无主键、可配置行数', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  await db.query('CREATE TABLE orders(a TEXT,b INT, PRIMARY KEY(b,a))')
  const [o] = await db.objects()
  assert.equal(inspect(samples[0], o), 'SELECT *\nFROM `orders`\nORDER BY `b` DESC, `a` DESC\nLIMIT 20;')
  assert.equal(inspect(samples[0], { name: 'we`ird', type: 'table' }), 'SELECT *\nFROM `we``ird`\nLIMIT 20;')
  assert.equal(
    inspect(samples[0], o, { limit: 50, desc: false }, 'a'),
    'SELECT `a`\nFROM `orders`\nORDER BY `b` ASC, `a` ASC\nLIMIT 50;',
  )
})
