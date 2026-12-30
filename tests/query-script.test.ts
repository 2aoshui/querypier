import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { samples } from '../src/main/demo'
import { mayWrite, runSqlScript } from '../src/main/query-script'
import { openSql } from '../src/main/sql'
import { MySQL } from '../src/main/sqlDriver'
import { splitSqlScript } from '../src/shared/sql-script'

const mysql = (script: string) => splitSqlScript(script, 'mysql').map((s) => s.sql)

test('MySQL 脚本在 USE 后沿用同一会话，逐条等待 SET 和 INSERT SELECT', async () => {
  const set = 'SET @id := (SELECT IFNULL(MAX(id), 0) + 1 FROM items)'
  const insert = 'INSERT INTO items SELECT @id'
  const statements = mysql(`-- 迁移脚本\nUSE demo; ${set}; ${insert};\n${set}; ${insert};`)
  const inserted: number[] = []
  let id = 0
  const results = await runSqlScript(
    {
      async query(sql, unbound) {
        assert.equal(unbound, sql === 'USE demo')
        if (sql === 'USE demo') return { columns: [], rows: [], database: 'demo' }
        if (sql === set) {
          await setImmediate()
          id = inserted.length + 1
        } else {
          assert.equal(sql, insert)
          inserted.push(id)
        }
        return { columns: [], rows: [], affected: sql === insert ? 1 : 0 }
      },
    },
    statements,
    true,
  )
  assert.deepEqual(inserted, [1, 2])
  assert.deepEqual(
    results.map((r) => r.grid?.affected),
    [undefined, 0, 1, 0, 1],
  )
})

test('SQLite 脚本出错即停，保留成功结果与显式事务，允许用户回滚', async (t) => {
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  const script = `CREATE TABLE items(id INTEGER PRIMARY KEY);
    INSERT INTO items VALUES (1);
    BEGIN;
    INSERT INTO items VALUES (2);
    SELECT id FROM items ORDER BY id;
    INSERT INTO items VALUES (2);
    DELETE FROM items;
    COMMIT;`
  const results = await runSqlScript(
    db,
    splitSqlScript(script, 'sqlite').map((s) => s.sql),
  )
  assert.equal(results.length, 6)
  assert.equal(results[3].grid?.affected, 1)
  assert.deepEqual(results[4].grid?.rows, [[1], [2]])
  assert.match(results[5].error ?? '', /UNIQUE/)
  assert.deepEqual((await db.query('SELECT COUNT(*) FROM items')).rows, [[2]])
  await db.query('ROLLBACK')
  assert.deepEqual((await db.query('SELECT id FROM items')).rows, [[1]])
})

test('脚本写入判断检查后续语句，忽略普通注释，保留可执行注释', () => {
  assert.equal(mayWrite(mysql('-- DELETE FROM x;\nSELECT 1; /* INSERT */ SHOW TABLES;')), false)
  assert.equal(mayWrite(mysql('SELECT 1; # 提示\nUPDATE items SET n=1;')), true)
  assert.equal(mayWrite(mysql('SELECT 1; /*! SET @n=1 */;')), true)
})

test('取消脚本不会启动下一条语句', async () => {
  const controller = new AbortController()
  const seen: string[] = []
  const script = runSqlScript(
    {
      async query(sql, _unbound, signal) {
        assert.equal(signal, controller.signal)
        seen.push(sql)
        controller.abort()
        return { columns: [], rows: [] }
      },
    },
    ['SELECT 1', 'DELETE FROM items'],
    false,
    controller.signal,
  )
  const results = await script
  assert.deepEqual(results[0].grid?.rows, [])
  assert.equal(results[1].cancelled, true)
  assert.match(results[1].error ?? '', /未执行/)
  assert.deepEqual(seen, ['SELECT 1'])
})

test('MySQL 取消请求完成前不释放连接，防止误停后续查询', async () => {
  const controller = new AbortController()
  const pending = new EventEmitter()
  let finish!: (ok: boolean) => void
  const cancelled = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const db = Object.assign(Object.create(MySQL.prototype), {
    connection: { query: () => pending },
    cancelQuery: () => cancelled,
  }) as MySQL
  let settled = false
  const query = db.query('SELECT 1', false, controller.signal).finally(() => {
    settled = true
  })
  const rejection = assert.rejects(query, /取消/)
  controller.abort()
  pending.emit('end')
  await setImmediate()
  assert.equal(settled, false)
  finish(true)
  await rejection
})

test('执行中停止，仍报告之前成功的行数，本条结果标为未确认', async () => {
  const controller = new AbortController()
  const results = await runSqlScript(
    {
      async query(sql) {
        if (sql === 'INSERT INTO t VALUES (1)') return { columns: [], rows: [], affected: 1 }
        controller.abort()
        throw Error('任务已取消')
      },
    },
    ['INSERT INTO t VALUES (1)', 'UPDATE t SET n=2', 'DELETE FROM t'],
    false,
    controller.signal,
  )
  assert.equal(results.length, 2)
  assert.equal(results[0].grid?.affected, 1)
  assert.equal(results[1].cancelled, true)
  assert.match(results[1].error ?? '', /结果未确认/)
})
