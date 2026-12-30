import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { createWorker } from '../src/main/worker'
import { createFileWorker } from '../src/main/file-client'
import { openSql } from '../src/main/sql'
import { MySQL } from '../src/main/sqlDriver'
import { readChunks, writeChunks } from '../src/main/ssh-text'
import { samples } from '../src/main/demo'
import type { Grid, Profile, StatementResult } from '../src/shared/types'

const dataWorkerPath = resolve('dist/data.cjs')
const fileWorkerPath = resolve('dist/file-worker.cjs')

function ensureWorkerBundles() {
  if (!existsSync(dataWorkerPath) || !existsSync(fileWorkerPath)) {
    execFileSync(process.execPath, [resolve('scripts/build.mjs')], { stdio: 'inherit' })
  }
}

test('脚本独占同一连接，其他标签的查询等到全部语句完成', async (t) => {
  ensureWorkerBundles()
  const dir = await mkdtemp(join(tmpdir(), 'pier-script-'))
  const pool = createWorker(dir, { workerPath: dataWorkerPath })
  t.after(async () => {
    await pool.stop()
    await rm(dir, { recursive: true, force: true })
  })
  const id = 'script'
  await pool.call('connect', { ...samples[0], id, database: ':memory:' })
  const sql = ['CREATE TEMP TABLE log(id INT)', 'INSERT INTO log VALUES (1)', 'SELECT id FROM log']
  const run = pool.call<StatementResult[]>('runScript', id, sql, 'script-task')
  const other = pool.call<Grid>('query', id, 'SELECT id FROM log')
  const [steps, query] = await Promise.all([run, other])
  assert.equal(steps[1].grid?.affected, 1)
  assert.deepEqual(steps[2].grid?.rows, [[1]])
  assert.deepEqual(query.rows, [[1]])
})

test('SQLite 独立调度、任务取消与跨线程同步', { timeout: 20000 }, async (t) => {
  ensureWorkerBundles()
  const dir = await mkdtemp(join(tmpdir(), 'pier-pool-'))
  const pool = createWorker(dir, { workerPath: dataWorkerPath, maxSqliteWorkers: 2 })
  t.after(async () => {
    await pool.stop()
    await rm(dir, { recursive: true, force: true })
  })

  const dbA = join(dir, 'a.sqlite')
  const dbB = join(dir, 'b.sqlite')
  await writeFile(dbA, '')
  await writeFile(dbB, '')
  const profA: Profile = {
    id: 'sql-a',
    name: 'A',
    kind: 'sqlite',
    host: '',
    port: 0,
    user: '',
    database: dbA,
    tls: false,
  }
  const profB: Profile = {
    id: 'sql-b',
    name: 'B',
    kind: 'sqlite',
    host: '',
    port: 0,
    user: '',
    database: dbB,
    tls: false,
  }

  await pool.call('connect', profA)
  await pool.call('connect', profB)

  // 1. Slow recursive CTE on A must NOT block fast SELECT 1 on B.
  let aDoneAt = 0
  let bDoneAt = 0
  const slowSql =
    'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 1800000) SELECT SUM(x) FROM cnt'
  const slowPromise = pool.call('query', 'sql-a', slowSql, 'slow-1').then((r) => {
    aDoneAt = performance.now()
    return r
  })
  // Give worker A a brief moment to enter the synchronous SQLite CTE.
  await new Promise((r) => setTimeout(r, 15))
  const fastStart = performance.now()
  const fastRes = await pool.call<{ rows: unknown[][] }>('query', 'sql-b', 'SELECT 1')
  bDoneAt = performance.now()
  assert.deepEqual(fastRes.rows, [[1]])
  await slowPromise
  assert.ok(bDoneAt < aDoneAt, `expected B (${bDoneAt - fastStart}ms) to finish before slow A`)

  // 2. Cancelling a runaway synchronous SQLite query stops it and recovers connection A.
  // Exceed the worker's 150 ms grace period. Native SQLite can finish the CTE
  // before the thread exits, so keep that wait well below the test timeout.
  const hugeSql =
    'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 12000000) SELECT SUM(x) FROM cnt'
  const runaway = pool.call('query', 'sql-a', hugeSql, 'cancel-me')
  const runawayResult = runaway.then(
    () => undefined,
    (e) => e as Error,
  )
  await new Promise((r) => setTimeout(r, 30))
  const cancelled = await pool.call<{ cancelled: boolean; phase: string }>('cancelTask', 'cancel-me')
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.phase, 'cancelled')
  const err = await runawayResult
  assert.ok(err && /取消/.test(err.message), `expected cancel error, got ${err}`)
  const recovered = await pool.call<{ rows: unknown[][] }>('query', 'sql-a', 'SELECT 42')
  assert.deepEqual(recovered.rows, [[42]])

  // 3. Cross-worker SQLite sync between A (slot 0) and B (slot 1) works with ordered locks.
  await pool.call('query', 'sql-a', 'CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)')
  await pool.call('query', 'sql-a', "INSERT INTO t VALUES (1, 'alpha'), (2, 'beta')")
  const schemaPlan = await pool.call<{ fingerprint: string; changes: number }>('sync', 'sql-a', 'sql-b', 't', 'schema')
  assert.equal(schemaPlan.changes, 1)
  await pool.call('sync', 'sql-a', 'sql-b', 't', 'schema', schemaPlan.fingerprint)
  const dataPlan = await pool.call<{ fingerprint: string; changes: number }>('sync', 'sql-a', 'sql-b', 't', 'data')
  assert.equal(dataPlan.changes, 2)
  await pool.call('sync', 'sql-a', 'sql-b', 't', 'data', dataPlan.fingerprint)
  const synced = await pool.call<{ rows: unknown[][] }>('query', 'sql-b', 'SELECT * FROM t ORDER BY id')
  assert.deepEqual(synced.rows, [
    [1, 'alpha'],
    [2, 'beta'],
  ])
})

test('文件工作线程 · 异步解析导入快照、释放资源与导出文件', { timeout: 15000 }, async (t) => {
  ensureWorkerBundles()
  const dir = await mkdtemp(join(tmpdir(), 'pier-fileworker-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fw = createFileWorker(fileWorkerPath)
  t.after(() => fw.stop())

  const csvPath = join(dir, 'sample.csv')
  const lines = ['id,name']
  for (let i = 1; i <= 500; i++) lines.push(`${i},item-${i}`)
  await writeFile(csvPath, lines.join('\n'), 'utf8')

  const preview = await fw.call<{
    snapshotId: string
    file: string
    columns: string[]
    rows: unknown[][]
    totalRows: number
  }>('parseImportFile', csvPath, 16)
  assert.equal(preview.file, 'sample.csv')
  assert.deepEqual(preview.columns, ['id', 'name'])
  assert.equal(preview.totalRows, 500)
  assert.equal(preview.rows.length, 20)

  const full = await fw.call<{ columns: string[]; rows: unknown[][] }>('getSnapshot', preview.snapshotId)
  assert.equal(full.rows.length, 500)
  await fw.call('discardSnapshot', preview.snapshotId)
  await assert.rejects(fw.call('getSnapshot', preview.snapshotId), /失效/)

  const outPath = join(dir, 'out.json')
  const exported = await fw.call<string>('exportRowsFile', outPath, { columns: ['a'], rows: [[1], [2]] }, 'json')
  assert.equal(exported, 'out.json')
  assert.deepEqual(JSON.parse(await readFile(outPath, 'utf8')), [{ a: 1 }, { a: 2 }])
})

test('批量参数化写入 · 大量导入分批提交、冲突整批回滚、MySQL 警告中止', async (t) => {
  // SQLite 1,250 rows across multiple batches + duplicate key rollback in later batch.
  const db = await openSql(samples[0], ':memory:')
  t.after(() => db.close())
  await db.query('CREATE TABLE batch_items(id INTEGER PRIMARY KEY, label TEXT)')
  const rows = Array.from({ length: 1250 }, (_, i) => [i + 1, 'row-' + (i + 1)])
  assert.equal(await db.importRows('batch_items', ['id', 'label'], rows), 1250)
  assert.deepEqual((await db.query('SELECT COUNT(*) FROM batch_items')).rows, [[1250]])

  await db.query('DELETE FROM batch_items')
  const badRows = Array.from({ length: 650 }, (_, i) => [i === 640 ? 1 : i + 1, 'v'])
  await assert.rejects(db.importRows('batch_items', ['id', 'label'], badRows), /UNIQUE|PRIMARY/)
  assert.deepEqual((await db.query('SELECT COUNT(*) FROM batch_items')).rows, [[0]])

  // MySQL executeBatchInsert chunks 500 rows into 3 batched statements (200 + 200 + 100) and aborts on warningStatus.
  const execCalls: { sql: string; params: unknown[] }[] = []
  let warnOnBatch = false
  const mysql = Object.create(MySQL.prototype) as InstanceType<typeof MySQL>
  Object.assign(mysql, {
    kind: 'mysql',
    selected: 'shop',
    connection: {
      promise: () => ({
        async execute(sql: string, params: unknown[]) {
          execCalls.push({ sql, params })
          const rowCount = params.length / 2
          return [{ affectedRows: rowCount, warningStatus: warnOnBatch ? 1 : 0 }]
        },
      }),
    },
  })
  const mysqlRows = Array.from({ length: 500 }, (_, i) => [i + 1, 'val'])
  await mysql.executeBatchInsert('orders', ['id', 'note'], mysqlRows)
  assert.equal(execCalls.length, 3)
  assert.equal(execCalls[0].params.length, 400)
  assert.equal(execCalls[1].params.length, 400)
  assert.equal(execCalls[2].params.length, 200)

  warnOnBatch = true
  await assert.rejects(mysql.executeBatchInsert('orders', ['id', 'note'], [[1, 'x']]), /MySQL 警告/)
})

test('SFTP 分块并发读写 · 验证乱序到达、短读拼接、并发上限与错误中止', async () => {
  const payload = Buffer.alloc(256 * 1024)
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff

  let inFlightRead = 0
  let maxInFlightRead = 0
  const readDest = Buffer.alloc(payload.length)
  const mockReadSftp = {
    read(
      _handle: Buffer,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
      cb: (err: Error | null | undefined, bytesRead: number) => void,
    ) {
      inFlightRead++
      maxInFlightRead = Math.max(maxInFlightRead, inFlightRead)
      // Simulate short reads and out-of-order latency.
      const take = Math.min(length, 11_111)
      const delay = ((position / 32768) % 3) * 4 + 1
      setTimeout(() => {
        inFlightRead--
        payload.copy(buffer, offset, position, position + take)
        cb(null, take)
      }, delay)
    },
  }
  await readChunks(mockReadSftp as any, Buffer.alloc(1), readDest, 0, 6)
  assert.deepEqual(readDest, payload)
  assert.ok(maxInFlightRead >= 2 && maxInFlightRead <= 6, `read concurrency was ${maxInFlightRead}`)

  // Truncated EOF throws cleanly.
  const eofSftp = {
    read(_h: Buffer, _b: Buffer, _o: number, _l: number, _p: number, cb: (e: null, n: number) => void) {
      cb(null, 0)
    },
  }
  await assert.rejects(readChunks(eofSftp as any, Buffer.alloc(1), Buffer.alloc(65536), 0, 6), /截断/)

  // Concurrent out-of-order writes assemble exact target buffer within concurrency cap.
  const written = Buffer.alloc(payload.length)
  let inFlightWrite = 0
  let maxInFlightWrite = 0
  const mockWriteSftp = {
    write(
      _handle: Buffer,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
      cb: (err?: Error | null) => void,
    ) {
      inFlightWrite++
      maxInFlightWrite = Math.max(maxInFlightWrite, inFlightWrite)
      const delay = (5 - ((position / 32768) % 5)) * 2
      setTimeout(() => {
        inFlightWrite--
        buffer.copy(written, position, offset, offset + length)
        cb(null)
      }, delay)
    },
  }
  await writeChunks(mockWriteSftp as any, Buffer.alloc(1), payload, 6)
  assert.deepEqual(written, payload)
  assert.ok(maxInFlightWrite >= 2 && maxInFlightWrite <= 6, `write concurrency was ${maxInFlightWrite}`)
})
