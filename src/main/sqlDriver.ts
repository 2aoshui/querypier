import { DatabaseSync } from 'node:sqlite'
import { connect as connectPipe } from 'node:net'
import { realpathSync } from 'node:fs'
import {
  createConnection,
  type Connection,
  type FieldPacket,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2'
import type { Cell, Grid, Profile } from '../shared/types'
import type { MysqlSslOptions } from './tls'
import { randomUUID } from 'node:crypto'

export const MAX_ROWS = 10_000
const DISPLAY_ROWS = 1000
const MAX_BYTES = 16 * 1024 * 1024

export interface Column {
  name: string
  type: string
  pk: number
  notNull: boolean
  defaultValue: Cell
  extra: string
  collation: string
  comment?: string
}

export interface Table {
  name: string
  type: 'table' | 'view'
  engine: string
  comment?: string
  columns: Column[]
}

export function quote(name: string): string {
  if (!name || name.includes('\0')) throw new Error('无效的表名或字段名')
  return '`' + name.replaceAll('`', '``') + '`'
}

function asCell(value: unknown): Cell {
  if (value == null || typeof value === 'string' || typeof value === 'number') return value ?? null
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value)
  if (value instanceof Uint8Array) return '0x' + Buffer.from(value).toString('hex')
  return JSON.stringify(value)
}

// Keep duplicate aliases in their original positions and bound the payload sent to Electron.
function result(limit: number, forSync: boolean) {
  const grid: Grid = { columns: [], rows: [] }
  let bytes = 0
  let binary = false
  function push(row: unknown[]) {
    if (grid.rows.length >= limit || grid.truncated) {
      grid.truncated = true
      return
    }
    if (forSync && row.some((value) => value instanceof Uint8Array)) binary = true
    const cells = row.map(asCell)
    bytes += Buffer.byteLength(JSON.stringify(cells))
    if (bytes <= MAX_BYTES) grid.rows.push(cells)
    else grid.truncated = true
  }
  function finish() {
    if (binary) throw new Error('暂不支持含二进制值的表同步或行编辑')
    if (forSync && grid.truncated) throw new Error(`单表同步上限为 ${limit} 行、16 MiB`)
    return grid
  }
  return { grid, push, finish }
}

function singleStatement(db: DatabaseSync, sql: string) {
  let stmt: ReturnType<DatabaseSync['prepare']>
  try {
    stmt = db.prepare(sql)
  } catch (e) {
    if (e instanceof Error && /no statements/i.test(e.message)) {
      throw new Error('请输入可执行的 SQL')
    }
    throw e
  }
  // Let SQLite parse the statement boundary, including strings and trigger bodies.
  let source: string
  try {
    source = stmt.sourceSQL
  } catch {
    throw new Error('请输入可执行的 SQL')
  }
  const tail = sql
    .slice(source.length)
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '')
    .trim()
  if (tail) throw new Error('每次只能执行一条 SQL，请选中需要执行的语句')
  stmt.setReadBigInts(true)
  stmt.setReturnArrays(true)
  return stmt
}

export class SQLite {
  readonly kind = 'sqlite'
  private readonly db: DatabaseSync
  private readonly instanceId = randomUUID()
  constructor(public readonly path: string) {
    this.db = new DatabaseSync(path, { timeout: 3000 })
    try {
      // SQLite defers validating the file format until the first actual read.
      this.db.prepare('PRAGMA schema_version').get()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  async *scan(sql: string) {
    for (const row of singleStatement(this.db, sql).iterate()) yield (row as unknown as unknown[]).map(asCell)
  }
  async query(sql: string, forSync = false): Promise<Grid> {
    const stmt = singleStatement(this.db, sql)
    const out = result(forSync ? MAX_ROWS : DISPLAY_ROWS, forSync)
    out.grid.columns = stmt.columns().map((column) => column.name)
    if (!out.grid.columns.length) {
      const { changes } = stmt.run()
      // sqlite3_changes() keeps the previous DML count across DDL.
      out.grid.affected = /^\s*(insert|delete|update|replace|with)\b/i.test(sql) ? Number(changes) : 0
    } else {
      for (const row of stmt.iterate()) {
        out.push(row as unknown as unknown[])
        if (out.grid.truncated) break
      }
    }
    return out.finish()
  }

  async catalog(_database?: string, only?: string): Promise<Table[]> {
    const rows = this.db
      .prepare(
        `SELECT s.name, s.type, x.name AS col, x.type AS decl, x.pk,
        x."notnull" AS required, x.dflt_value, x.hidden
      FROM main.sqlite_schema s LEFT JOIN pragma_table_xinfo(s.name, 'main') AS x
      WHERE s.type IN ('table','view') AND s.name NOT GLOB 'sqlite_*' AND (? IS NULL OR s.name=?)
      ORDER BY s.name, x.cid`,
      )
      .all(only ?? null, only ?? null)
    const tables = new Map<string, Table>()
    for (const r of rows) {
      const name = String(r.name)
      if (!tables.has(name))
        tables.set(name, {
          name,
          type: r.type === 'view' ? 'view' : 'table',
          engine: 'SQLite',
          columns: [],
        })
      if (r.col != null)
        tables.get(name)!.columns.push({
          name: String(r.col),
          type: String(r.decl),
          pk: Number(r.pk),
          notNull: !!r.required,
          defaultValue: r.dflt_value == null ? null : String(r.dflt_value),
          extra: r.hidden ? 'generated' : '',
          collation: '',
        })
    }
    return [...tables.values()]
  }

  async rows(sql: string, params: Cell[], strict = false): Promise<Grid> {
    const stmt = singleStatement(this.db, sql)
    const out = result(DISPLAY_ROWS, strict)
    out.grid.columns = stmt.columns().map((c) => c.name)
    for (const row of stmt.iterate(...params)) {
      out.push(row as unknown as unknown[])
      if (out.grid.truncated) break
    }
    return out.finish()
  }

  async execute(sql: string, params: Cell[] = []): Promise<void> {
    const stmt = singleStatement(this.db, sql)
    const info = stmt.run(
      ...params.map((value) =>
        typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value,
      ),
    )
    if (params.length && Number(info.changes) !== 1) throw new Error('实际写入行数不符，请检查约束和触发器')
  }

  async clear(sql: string) {
    return String(singleStatement(this.db, sql).run().changes)
  }
  async identity() {
    return this.path === ':memory:' ? this.instanceId : realpathSync.native(this.path)
  }

  async ensureReady() {
    if (this.db.isTransaction) throw new Error('请先提交或回滚当前事务')
  }

  async close() {
    this.db.close()
  }
}

export class MySQL {
  readonly kind = 'mysql'
  private readonly connection: Connection
  private failure?: Error

  constructor(
    profile: Profile,
    pipe?: string,
    tlsOptions?: {
      ssl?: MysqlSslOptions
      allowPublicKeyRetrieval?: boolean
    },
  ) {
    const ssl = tlsOptions
      ? tlsOptions.ssl
      : profile.tls
        ? { rejectUnauthorized: true, verifyIdentity: true }
        : undefined
    this.connection = createConnection({
      host: profile.host,
      stream: pipe ? connectPipe({ path: pipe }) : undefined,
      port: profile.port,
      user: profile.user,
      password: profile.password,
      database: profile.database || undefined,
      ssl,
      allowPublicKeyRetrieval: tlsOptions?.allowPublicKeyRetrieval,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      jsonStrings: true,
      charset: 'utf8mb4',
      flags: ['-LOCAL_FILES'],
      multipleStatements: false,
      connectTimeout: 10_000,
    })
    this.connection.on('error', (error) => {
      this.failure = error
    })
  }

  async connect() {
    await this.connection.promise().ping()
  }

  async *scan(sql: string) {
    if (this.failure) throw this.failure
    const stream = this.connection.query({ sql, rowsAsArray: true }).stream({ highWaterMark: 128 })
    for await (const row of stream) yield (row as unknown[]).map(asCell)
  }
  query(sql: string, forSync = false): Promise<Grid> {
    if (this.failure) return Promise.reject(this.failure)
    const out = result(forSync ? MAX_ROWS : DISPLAY_ROWS, forSync)
    return new Promise((resolve, reject) => {
      // Streaming avoids buffering entire unbounded SELECTs in the driver.
      let sets = 0
      const q = this.connection.query({ sql, rowsAsArray: true, timeout: 60_000 })
      q.on('fields', (fields?: FieldPacket[]) => {
        if (!fields) return
        if (++sets === 1) out.grid.columns = fields.map((field) => field.name)
        else out.grid.truncated = true
      })
      q.on('result', (row: unknown[] | ResultSetHeader) => {
        if (Array.isArray(row)) out.push(row)
        else if (!sets) out.grid.affected = row.affectedRows
      })
      q.on('error', reject)
      q.on('end', () => {
        try {
          resolve(out.finish())
        } catch (error) {
          reject(error)
        }
      })
    })
  }

  selected = ''
  async currentDatabase() {
    const [rows] = await this.connection.promise().query<RowDataPacket[]>('SELECT DATABASE() AS db')
    this.selected = String(rows[0].db ?? '')
    return this.selected
  }
  async tables(database: string) {
    if (!database) throw Error('请先选择数据库')
    const [rows] = await this.connection.promise().execute<RowDataPacket[]>(
      `SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA=?
       ORDER BY TABLE_NAME`,
      [database],
    )
    return rows.map((row) => {
      const type = String(row.TABLE_TYPE).includes('VIEW') ? 'view' : 'table'
      const raw = String(row.TABLE_COMMENT ?? '').trim()
      const comment = type === 'view' && raw === 'VIEW' ? '' : raw
      return {
        name: String(row.TABLE_NAME),
        type,
        ...(comment ? { comment } : {}),
      }
    })
  }
  async databases() {
    const current = await this.currentDatabase()
    const [rows] = await this.connection
      .promise()
      .query<RowDataPacket[]>({ sql: 'SHOW DATABASES', rowsAsArray: true })
    return rows.map((row) => ({ name: String(row[0]), type: 'database', active: row[0] === current }))
  }
  async select(database: string) {
    if ((await this.currentDatabase()) === database) return
    await this.ensureReady()
    await this.connection.promise().query('USE ' + quote(database))
    this.selected = database
  }
  async catalog(database?: string, only?: string): Promise<Table[]> {
    const schema = database ?? (await this.currentDatabase())
    if (!schema) return []
    const [rows] = await this.connection.promise().execute<RowDataPacket[]>(
      `
      SELECT t.TABLE_NAME, t.TABLE_TYPE, t.ENGINE, t.TABLE_COMMENT, c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE,
        c.COLUMN_DEFAULT, c.EXTRA, c.COLUMN_COMMENT, c.COLLATION_NAME, p.ORDINAL_POSITION AS pk
      FROM INFORMATION_SCHEMA.TABLES t
      JOIN INFORMATION_SCHEMA.COLUMNS c ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
      LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE p ON p.TABLE_SCHEMA=t.TABLE_SCHEMA
        AND p.TABLE_NAME=t.TABLE_NAME AND p.COLUMN_NAME=c.COLUMN_NAME AND p.CONSTRAINT_NAME='PRIMARY'
      WHERE t.TABLE_SCHEMA=? ${only !== undefined ? 'AND t.TABLE_NAME=?' : ''} ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION`,
      only !== undefined ? [schema, only] : [schema],
    )
    const tables = new Map<string, Table>()
    for (const r of rows) {
      const name = r.TABLE_NAME
      if (!tables.has(name)) {
        const type = r.TABLE_TYPE === 'VIEW' ? 'view' : 'table'
        const raw = String(r.TABLE_COMMENT ?? '').trim()
        const comment = type === 'view' && raw === 'VIEW' ? '' : raw
        tables.set(name, {
          name,
          type,
          engine: r.ENGINE,
          ...(comment ? { comment } : {}),
          columns: [],
        })
      }
      const colComment = String(r.COLUMN_COMMENT ?? '').trim()
      tables.get(name)!.columns.push({
        name: r.COLUMN_NAME,
        type: r.COLUMN_TYPE,
        pk: Number(r.pk),
        notNull: r.IS_NULLABLE === 'NO',
        defaultValue: r.COLUMN_DEFAULT,
        extra: r.EXTRA,
        comment: colComment || undefined,
        collation: r.COLLATION_NAME ?? '',
      })
    }
    return [...tables.values()]
  }

  async rows(sql: string, params: Cell[], strict = false): Promise<Grid> {
    const [rows, fields] = await this.connection
      .promise()
      .execute<RowDataPacket[][]>({ sql, rowsAsArray: true }, params)
    const out = result(DISPLAY_ROWS, strict)
    out.grid.columns = fields.map((f) => f.name)
    for (const row of rows) out.push(row)
    return out.finish()
  }

  async execute(sql: string, params: Cell[] = []): Promise<void> {
    if (params.length) {
      const [info] = await this.connection.promise().execute<ResultSetHeader>(sql, params)
      if (info.affectedRows !== 1) throw new Error('实际写入行数不符，请刷新后重试')
      if (info.warningStatus) throw new Error('写入出现 MySQL 警告，已中止操作。请检查类型和字段长度')
    } else await this.connection.promise().query(sql)
  }

  async clear(sql: string) {
    const [info] = await this.connection.promise().query<ResultSetHeader>(sql)
    if (info.warningStatus) throw Error('MySQL 清空表时出现警告，操作已中止')
    return String(info.affectedRows)
  }
  async identity() {
    const [rows] = await this.connection
      .promise()
      .query<RowDataPacket[]>('SELECT DATABASE() AS db, @@server_uuid AS serverId')
    if (!rows[0].db) throw new Error('请先选择 MySQL 数据库')
    return JSON.stringify([rows[0].serverId, rows[0].db])
  }

  async ensureReady() {
    // SERVER_STATUS_IN_TRANS and SERVER_STATUS_AUTOCOMMIT. START TRANSACTION
    // would otherwise implicitly commit SQL the user ran in the editor.
    const [info] = await this.connection.promise().query<ResultSetHeader>('DO 0')
    if ((info.serverStatus & 3) !== 2) throw new Error('请先提交或回滚当前事务，并启用自动提交')
  }

  async close() {
    this.connection.destroy()
  }
}

export type Driver = SQLite | MySQL

export function tableRef(db: Driver, table: string) {
  // MySQL prepared statements retain the database used at prepare time. Qualify
  // generated SQL so the statement cache cannot mix same-named tables across schemas.
  return (db.kind === 'sqlite' ? 'main.' : quote(db.selected) + '.') + quote(table)
}

export function insertSql(db: Driver, table: string, columns: string[]) {
  return `INSERT${db.kind === 'sqlite' ? ' OR ABORT' : ''} INTO ${tableRef(db, table)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
}

export function isGenerated(column: Column) {
  return /generated/i.test(column.extra.replace('DEFAULT_GENERATED', ''))
}

export function checkWritable(table?: Table): asserts table is Table {
  if (table?.type !== 'table') throw new Error('找不到目标表，请检查表名或先同步表结构')
  if (table.engine !== 'SQLite' && table.engine !== 'InnoDB')
    throw new Error('仅支持写入 SQLite 和 MySQL InnoDB 表')
}
