import { designTable, changeTable } from './design'
import { exportTable } from './table-export'
import type { SyncTables, TableChange, TableFormat } from '../shared/types'
import type { TableDetails, DesignChange, DesignPlan } from '../shared/types'
import { details } from './table-details'
import { browseTable, writeTableRow } from './table'
import type { Cell, DbObject, Grid, Profile, SyncPlan, Browse, TablePage, WriteRow } from '../shared/types'
import { checkWritable, insertSql, isGenerated, MAX_ROWS, MySQL, SQLite, type Driver } from './sqlDriver'
import { makePlan, syncBatch } from './sqlSync'
import { buildMysqlSsl, loadSslMaterials, resolveSslMode } from './tls'

export interface SqlSession {
  readonly mysql?: Pick<MySQL, 'prepareTask' | 'keepAlive' | 'onState'>
  tree(database?: string): Promise<DbObject[]>
  select(database: string): Promise<void>
  ensureReady(): Promise<void>
  changeTable(change: TableChange, expected?: string): Promise<DesignPlan>
  exportTable(table: string, format: TableFormat, path: string): Promise<number>
  design(table: string, change: DesignChange, expected?: string): Promise<DesignPlan>
  details(table: string): Promise<TableDetails>
  browse(options: Browse): Promise<TablePage>
  writeRow(change: WriteRow): Promise<void>
  query(text: string, unbound?: boolean, signal?: AbortSignal): Promise<Grid>
  objects(database?: string, only?: string): Promise<DbObject[]>
  importRows(table: string, columns: string[], rows: Cell[][]): Promise<number>
  close(): Promise<void>
}

async function transaction<T>(db: Driver, fn: () => Promise<T>): Promise<T> {
  await db.execute(db.kind === 'sqlite' ? 'BEGIN IMMEDIATE' : 'START TRANSACTION')
  try {
    const result = await fn()
    await db.execute('COMMIT')
    return result
  } catch (error) {
    await db.execute('ROLLBACK').catch(() => {})
    throw error
  }
}

// One operation exclusively owns the session until its transaction completes.
class Session implements SqlSession {
  private busy = false
  private closed = false
  constructor(readonly db: Driver) {}

  get mysql() {
    return this.db.kind === 'mysql' ? this.db : undefined
  }

  async run<T>(fn: (db: Driver) => Promise<T>) {
    if (this.closed) throw new Error('连接已关闭')
    if (this.busy) throw new Error('连接正在执行其他操作，请稍后重试')
    this.busy = true
    try {
      return await fn(this.db)
    } catch (error) {
      this.mysql?.checkError(error)
      throw error
    } finally {
      this.busy = false
    }
  }

  ensureReady() {
    return this.run((db) => db.ensureReady())
  }

  changeTable(change: TableChange, expected?: string) {
    return this.run(async (db) => {
      await db.ensureReady()
      const work = () => changeTable(db, change, expected)
      const res =
        expected !== undefined && (db.kind === 'sqlite' || change.op === 'clear')
          ? await transaction(db, work)
          : await work()
      if (expected !== undefined) db.invalidateMetadata()
      return res
    })
  }
  exportTable(table: string, format: TableFormat, path: string) {
    return this.run((db) => exportTable(db, table, format, path))
  }
  design(table: string, change: DesignChange, expected?: string) {
    return this.run(async (db) => {
      await db.ensureReady()
      const work = () => designTable(db, table, change, expected)
      const res = expected !== undefined && db.kind === 'sqlite' ? await transaction(db, work) : await work()
      if (expected !== undefined) db.invalidateMetadata()
      return res
    })
  }
  details(table: string) {
    return this.run((db) => details(db, table))
  }
  browse(options: Browse) {
    return this.run((db) => browseTable(db, options))
  }
  writeRow(change: WriteRow) {
    return this.run(async (db) => {
      await db.ensureReady()
      await transaction(db, () => writeTableRow(db, change))
    })
  }
  select(database: string) {
    return this.run(async (db) => {
      if (db.kind !== 'mysql' || !database) throw Error('请先选择 MySQL 数据库')
      await db.select(database)
    })
  }
  tree(database?: string) {
    const driver = this.db
    if (driver.kind === 'mysql')
      return this.run(() => (database ? driver.tables(database) : driver.databases()))
    return this.objects(database)
  }
  query(text: string, unbound?: boolean, signal?: AbortSignal) {
    return this.run(async (db) => {
      if (!text.trim() || text.includes('\0')) throw new Error('请输入有效的 SQL')
      if (
        unbound &&
        db.kind === 'mysql' &&
        !/^\s*(?:SHOW\s+DATABASES\b|USE\b|SELECT\s+VERSION\(\)\s*;?\s*$)/i.test(text) &&
        (await db.currentDatabase(true))
      )
        throw Error('当前查询尚未绑定数据库，请在运行前选择数据库')
      const grid = await db.query(text, false, signal)
      if (db.kind === 'mysql') {
        if (/^\s*USE\b/i.test(text)) {
          db.invalidateDatabase()
          grid.database = await db.currentDatabase(true)
        } else if (/^\s*(?:CREATE|DROP|ALTER|RENAME|TRUNCATE)\b/i.test(text)) {
          db.invalidateMetadata()
        }
      }
      return grid
    })
  }

  objects(database?: string, only?: string): Promise<DbObject[]> {
    return this.run(async (db) =>
      (await db.catalog(database, only)).map((table) => ({
        name: table.name,
        type: table.type,
        ...(table.comment ? { comment: table.comment } : {}),
        columns: table.columns.map((c) => ({
          name: c.name,
          type: c.type,
          primary: c.pk > 0,
          ...(c.pk ? { primaryOrder: c.pk } : {}),
          ...(c.comment ? { comment: c.comment } : {}),
        })),
      })),
    )
  }

  importRows(table: string, columns: string[], rows: Cell[][]) {
    return this.run(async (db) => {
      if (!columns.length || new Set(columns).size !== columns.length)
        throw new Error('请提供非空且不重复的列名')
      if (!rows.length || rows.length > MAX_ROWS) throw new Error(`每次请导入 1 到 ${MAX_ROWS} 行`)
      if (rows.some((r) => r.length !== columns.length)) throw new Error('数据行与表头列数不一致')
      await db.ensureReady()
      const target = (await db.catalog(undefined, table)).find((t) => t.name === table)
      checkWritable(target)
      for (const name of columns) {
        if (!target.columns.some((c) => c.name === name && !isGenerated(c))) {
          throw new Error(`目标表中不存在该可写字段：${name}`)
        }
      }
      return transaction(db, async () => {
        await db.executeBatchInsert(table, columns, rows)
        return rows.length
      })
    })
  }

  async close() {
    if (!this.closed) {
      this.closed = true
      await this.db.close()
    }
  }
}

export async function openSql(profile: Profile, sqlitePath: string, pipe?: string): Promise<SqlSession> {
  if (profile.kind === 'sqlite') return new Session(new SQLite(sqlitePath))
  if (profile.kind !== 'mysql') throw new Error('请选择 MySQL 或 SQLite 连接')
  const mode = resolveSslMode(profile)
  const materials = mode === 'disabled' ? {} : await loadSslMaterials(profile)
  const allowPublicKeyRetrieval =
    profile.allowPublicKeyRetrieval ?? (mode === 'preferred' || mode === 'disabled')

  async function tryConnect(ssl?: ReturnType<typeof buildMysqlSsl>) {
    const db = new MySQL(profile, pipe, { ssl, allowPublicKeyRetrieval })
    try {
      await db.connect()
      return new Session(db)
    } catch (error) {
      await db.close()
      throw error
    }
  }

  try {
    return await tryConnect(buildMysqlSsl(mode, materials))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    // In Navicat-style "preferred" mode, fall back to plaintext only when the server does not support SSL.
    if (mode === 'preferred' && code === 'HANDSHAKE_NO_SSL_SUPPORT') {
      try {
        return await tryConnect(undefined)
      } catch (fallbackError) {
        if (fallbackError instanceof Error && /allowPublicKeyRetrieval/.test(fallbackError.message)) {
          throw new Error('MySQL 8 认证需要 SSL 加密或开启「允许公钥检索」（可在连接设置 → SSL 中调整）')
        }
        throw fallbackError
      }
    }
    if (error instanceof Error && /allowPublicKeyRetrieval/.test(error.message)) {
      throw new Error('MySQL 8 认证需要 SSL 加密或开启「允许公钥检索」（可在连接设置 → SSL 中调整）')
    }
    throw error
  }
}

export async function syncSql(
  source: SqlSession,
  target: SqlSession,
  table: SyncTables,
  mode: 'schema' | 'data',
  fingerprint?: string,
): Promise<SyncPlan> {
  if (!(source instanceof Session && target instanceof Session) || source === target)
    throw new Error('请选择两个不同的连接')
  if (mode !== 'schema' && mode !== 'data') throw new Error('无效的同步类型')
  if (typeof table !== 'string' && !Array.isArray(table)) {
    if (table?.all !== true) throw Error('无效的比对范围')
    if (fingerprint !== undefined) throw Error('全库比对仅供预览，请选择需要同步的表')
  }
  return source.run((src) =>
    target.run(async (dst) => {
      if (src.kind !== dst.kind) throw new Error('只能在相同类型的数据库之间同步')
      await Promise.all([src.ensureReady(), dst.ensureReady()])
      const from = await src.identity()
      const to = await dst.identity()
      if (from === to) throw new Error('源库与目标库不能相同')
      const apply = fingerprint !== undefined
      const work = async () => {
        if (typeof table !== 'string') return syncBatch(src, dst, table, mode, [from, to], fingerprint)
        const { plan, execute } = await makePlan(src, dst, table, mode, apply, [from, to])
        if (apply) {
          if (!fingerprint || fingerprint !== plan.fingerprint) throw new Error('同步内容已变化，请重新预览')
          await execute()
        }
        return plan
      }
      // MySQL DDL implicitly commits. A schema plan issues at most one DDL there.
      return apply && (mode === 'data' || dst.kind === 'sqlite') ? transaction(dst, work) : work()
    }),
  )
}
