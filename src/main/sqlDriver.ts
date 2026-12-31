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
import type { Cell, ColumnKind, Grid, Profile } from '../shared/types'
import { isNumericSqlType } from '../shared/sort'
import type { MysqlSslOptions } from './tls'
import { randomUUID } from 'node:crypto'

export const MAX_ROWS = 10_000
const DISPLAY_ROWS = 1000
const MAX_BYTES = 16 * 1024 * 1024
// MySQL protocol field type codes for DECIMAL, TINY, SHORT, LONG, FLOAT, DOUBLE, LONGLONG, INT24, YEAR, NEWDECIMAL.
const MYSQL_NUMERIC_TYPES = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246])

function mysqlColumnTypes(fields: FieldPacket[]): ColumnKind[] {
  return fields.map((f) => {
    const code = f.columnType ?? f.type
    return code !== undefined && MYSQL_NUMERIC_TYPES.has(code) ? 'number' : 'text'
  })
}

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

function batchInsertChunks(columns: string[], rows: Cell[][], maxRows: number, maxParams: number, maxBytes: number) {
  const perRowParams = Math.max(1, columns.length)
  const rowCap = Math.max(1, Math.min(maxRows, Math.floor(maxParams / perRowParams)))
  const batches: Cell[][][] = []
  let current: Cell[][] = []
  let bytes = 0
  for (const row of rows) {
    let rowBytes = perRowParams * 4
    for (const cell of row) {
      if (typeof cell === 'string') rowBytes += Buffer.byteLength(cell) + 4
      else rowBytes += 12
    }
    if (current.length && (current.length >= rowCap || bytes + rowBytes > maxBytes)) {
      batches.push(current)
      current = []
      bytes = 0
    }
    current.push(row)
    bytes += rowBytes
  }
  if (current.length) batches.push(current)
  return batches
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
  async query(sql: string, forSync = false, signal?: AbortSignal): Promise<Grid> {
    if (signal?.aborted) throw new Error('任务已取消')
    const stmt = singleStatement(this.db, sql)
    const out = result(forSync ? MAX_ROWS : DISPLAY_ROWS, forSync)
    const cols = stmt.columns()
    out.grid.columns = cols.map((column) => column.name)
    if (cols.length) {
      const types: ColumnKind[] = cols.map((column) => (isNumericSqlType(column.type) ? 'number' : 'text'))
      if (types.includes('number')) out.grid.columnTypes = types
    }
    if (!out.grid.columns.length) {
      const { changes } = stmt.run()
      // sqlite3_changes() keeps the previous DML count across DDL.
      out.grid.affected = /^\s*(insert|delete|update|replace|with)\b/i.test(sql) ? Number(changes) : 0
    } else {
      for (const row of stmt.iterate()) {
        if (signal?.aborted) throw new Error('任务已取消')
        out.push(row as unknown as unknown[])
        if (out.grid.truncated) break
      }
    }
    return out.finish()
  }

  async catalog(_database?: string, only?: string, _useCache = false): Promise<Table[]> {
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

  invalidateMetadata(_schema?: string, _table?: string) {}

  async rows(sql: string, params: Cell[], strict = false): Promise<Grid> {
    const stmt = singleStatement(this.db, sql)
    const out = result(DISPLAY_ROWS, strict)
    const cols = stmt.columns()
    out.grid.columns = cols.map((c) => c.name)
    if (cols.length) {
      const types: ColumnKind[] = cols.map((c) => (isNumericSqlType(c.type) ? 'number' : 'text'))
      if (types.includes('number')) out.grid.columnTypes = types
    }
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

  async executeBatchInsert(table: string, columns: string[], rows: Cell[][]): Promise<void> {
    if (!rows.length) return
    const prefix = `INSERT OR ABORT INTO ${tableRef(this, table)} (${columns.map(quote).join(', ')}) VALUES `
    const tuple = '(' + columns.map(() => '?').join(', ') + ')'
    // SQLite default SQLITE_MAX_VARIABLE_NUMBER can be 999 on older builds; stay safely below 900.
    const batches = batchInsertChunks(columns, rows, 200, 900, 512 * 1024)
    for (const batch of batches) {
      const sql = prefix + batch.map(() => tuple).join(', ')
      const params: (string | number | bigint | null)[] = []
      for (const row of batch) {
        for (const value of row) {
          params.push(typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value)
        }
      }
      const stmt = singleStatement(this.db, sql)
      const info = stmt.run(...params)
      if (Number(info.changes) !== batch.length) {
        throw new Error('实际写入行数不符，请检查约束和触发器')
      }
    }
  }

  async clear(sql: string) {
    return String(singleStatement(this.db, sql).run().changes)
  }
  async identity(_force = false) {
    return this.path === ':memory:' ? this.instanceId : realpathSync.native(this.path)
  }

  async ensureReady() {
    if (this.db.isTransaction) throw new Error('请先提交或回滚当前事务')
  }

  async close() {
    this.db.close()
  }
}

const METADATA_TTL_MS = 30_000

export class MySQL {
  readonly kind = 'mysql'
  private connection: Connection
  private readonly profile: Profile
  private readonly pipe?: string
  private readonly tlsOptions?: { ssl?: MysqlSslOptions; allowPublicKeyRetrieval?: boolean }
  private failure?: Error
  private closed = false
  private online = false
  private checking?: Promise<void>
  private interrupted?: (error: Error) => void
  private transactionLost = false
  onState?: (online: boolean) => void
  private dbKnown = false
  private serverUuid = ''
  private metadataCache = new Map<string, { table: Table; at: number }>()

  constructor(
    profile: Profile,
    pipe?: string,
    tlsOptions?: {
      ssl?: MysqlSslOptions
      allowPublicKeyRetrieval?: boolean
    },
  ) {
    this.profile = profile
    this.pipe = pipe
    this.tlsOptions = tlsOptions
    this.connection = this.createConnection()
  }

  private createConnection() {
    const { profile, pipe, tlsOptions } = this
    const ssl = tlsOptions
      ? tlsOptions.ssl
      : profile.tls
        ? { rejectUnauthorized: true, verifyIdentity: true }
        : undefined
    const connection = createConnection({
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
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
    })
    connection.on('error', (error) => {
      if (this.connection === connection) this.lost(error)
    })
    return connection
  }

  // mysql2 updates this field from OK and result-set EOF packets, including
  // implicit commits. COM_PING does not change it.
  private inTransaction() {
    const { serverStatus } = this.connection as Connection & { serverStatus: number }
    return (serverStatus & 3) !== 2
  }

  private lost(error: Error) {
    if (this.closed || this.failure) return
    this.failure = error
    this.invalidateDatabase()
    this.serverUuid = ''
    if (this.online) {
      this.transactionLost ||= this.inTransaction()
      this.online = false
      this.onState?.(false)
    }
    // mysql2 can emit a fatal error only on the connection for streaming queries.
    this.interrupted?.(error)
  }

  // Promise-based commands can receive a fatal error without a connection event.
  checkError(error: unknown) {
    if (
      error instanceof Error &&
      ((error as { fatal?: boolean }).fatal ||
        this.connection.state === 'error' ||
        this.connection.state === 'disconnected')
    ) {
      this.lost(error)
    }
  }

  invalidateMetadata(schema?: string, table?: string) {
    if (!schema) {
      this.metadataCache.clear()
      return
    }
    if (table) {
      this.metadataCache.delete(schema + '\0' + table)
      return
    }
    const prefix = schema + '\0'
    for (const key of this.metadataCache.keys()) {
      if (key.startsWith(prefix)) this.metadataCache.delete(key)
    }
  }

  invalidateDatabase() {
    this.dbKnown = false
    this.metadataCache.clear()
  }

  private async ping(timeout: number) {
    let timer: NodeJS.Timeout | undefined
    const connection = this.connection
    try {
      await Promise.race([
        connection.promise().ping(),
        new Promise<never>((_, reject) => {
          this.interrupted = reject
          timer = setTimeout(() => reject(Error('MySQL 连接检测超时')), timeout)
        }),
      ])
      if (this.closed) throw Error('连接已关闭')
      if (this.failure) throw this.failure
    } catch (e) {
      this.lost(e as Error)
      connection.destroy()
      throw e
    } finally {
      clearTimeout(timer)
      this.interrupted = undefined
    }
  }

  async connect() {
    await this.ping(10_000)
    this.online = true
  }

  private probe() {
    // A task arriving during an idle heartbeat must wait for that same ping.
    return (this.checking ??= this.ping(5_000).finally(() => {
      this.checking = undefined
    }))
  }

  keepAlive() {
    // Do not prolong idle transactions (and their locks).
    if (this.online && !this.closed && !this.inTransaction()) void this.probe().catch(() => {})
  }

  // Called once under the worker's task lock, before USE or any user statement.
  // Never replace a connection inside a script, transaction, import or sync.
  async prepareTask(userSqlOrWrite: boolean, signal: AbortSignal) {
    if (this.checking || this.online) await this.probe().catch(() => {})
    if (this.closed || signal.aborted) throw Error('任务已取消')
    if (this.failure) {
      this.connection.destroy()
      try {
        this.connection = this.createConnection()
        this.failure = undefined
        await this.connect()
      } catch (e) {
        throw Error('MySQL 自动重连失败，本次操作未执行 · ' + (e as Error).message)
      }
      this.onState?.(true)
    }
    if (signal.aborted) throw Error('任务已取消')
    if (this.transactionLost && userSqlOrWrite) {
      this.transactionLost = false
      throw Error('MySQL 已重连，原事务或手动提交状态已丢失。本次操作未执行，请核对数据后重新开始事务。')
    }
  }

  async cancelQuery(): Promise<boolean> {
    const threadId = this.connection.threadId
    if (!threadId || !Number.isSafeInteger(threadId) || threadId <= 0) return false
    const ssl = this.tlsOptions
      ? this.tlsOptions.ssl
      : this.profile.tls
        ? { rejectUnauthorized: true, verifyIdentity: true }
        : undefined
    const ctrl = createConnection({
      host: this.profile.host,
      stream: this.pipe ? connectPipe({ path: this.pipe }) : undefined,
      port: this.profile.port,
      user: this.profile.user,
      password: this.profile.password,
      ssl,
      allowPublicKeyRetrieval: this.tlsOptions?.allowPublicKeyRetrieval,
      connectTimeout: 5_000,
    })
    try {
      await ctrl.promise().query('KILL QUERY ' + threadId)
      return true
    } catch {
      return false
    } finally {
      ctrl.destroy()
    }
  }

  async *scan(sql: string) {
    if (this.failure) throw this.failure
    const stream = this.connection.query({ sql, rowsAsArray: true }).stream({ highWaterMark: 128 })
    this.interrupted = (error) => stream.destroy(error)
    try {
      for await (const row of stream) yield (row as unknown[]).map(asCell)
    } finally {
      this.interrupted = undefined
    }
  }
  query(sql: string, forSync = false, signal?: AbortSignal): Promise<Grid> {
    if (this.failure) return Promise.reject(Error('MySQL 连接已断开，本条语句未执行'))
    if (signal?.aborted) return Promise.reject(new Error('任务已取消'))
    const out = result(forSync ? MAX_ROWS : DISPLAY_ROWS, forSync)
    return new Promise((resolve, reject) => {
      // Streaming avoids buffering entire unbounded SELECTs in the driver.
      let sets = 0
      let settled = false
      const done = (fn: () => void) => {
        if (settled) return
        settled = true
        this.interrupted = undefined
        signal?.removeEventListener('abort', onAbort)
        fn()
      }
      const onAbort = () => {
        // KILL QUERY addresses the connection. Hold its queue until the control
        // request settles, even if the original query finishes in the meantime.
        const finish = () => done(() => reject(new Error('任务已取消')))
        void this.cancelQuery().then(finish, finish)
      }
      this.interrupted = (error) => {
        if (!signal?.aborted)
          done(() => reject(Error('MySQL 连接中断，本条执行结果未确认，请核对数据 · ' + error.message)))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const q = this.connection.query({ sql, rowsAsArray: true, timeout: 60_000 })
      q.on('fields', (fields?: FieldPacket[]) => {
        if (!fields) return
        if (++sets === 1) {
          out.grid.columns = fields.map((field) => field.name)
          out.grid.columnTypes = mysqlColumnTypes(fields)
        } else out.grid.truncated = true
      })
      q.on('result', (row: unknown[] | ResultSetHeader) => {
        if (Array.isArray(row)) out.push(row)
        else if (!sets) out.grid.affected = row.affectedRows
      })
      q.on('error', (error) => {
        if (settled) return
        this.checkError(error)
        if (!signal?.aborted) done(() => reject(error))
      })
      q.on('end', () => {
        if (signal?.aborted) return
        done(() => {
          try {
            resolve(out.finish())
          } catch (error) {
            reject(error)
          }
        })
      })
    })
  }

  selected = ''
  async currentDatabase(force = false) {
    if (!force && this.dbKnown) return this.selected
    const [rows] = await this.connection.promise().query<RowDataPacket[]>('SELECT DATABASE() AS db')
    this.selected = String(rows[0].db ?? '')
    this.dbKnown = true
    return this.selected
  }
  async tables(database: string) {
    if (!database) throw Error('请先选择数据库')
    this.invalidateMetadata(database)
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
    this.invalidateMetadata()
    const current = await this.currentDatabase(true)
    const [rows] = await this.connection
      .promise()
      .query<RowDataPacket[]>({ sql: 'SHOW DATABASES', rowsAsArray: true })
    return rows.map((row) => ({ name: String(row[0]), type: 'database', active: row[0] === current }))
  }
  async select(database: string) {
    if (this.dbKnown && this.selected === database) return
    if ((await this.currentDatabase(true)) === database) return
    await this.ensureReady()
    await this.connection.promise().query('USE ' + quote(database))
    this.selected = database
    this.dbKnown = true
  }
  async catalog(database?: string, only?: string, useCache = false): Promise<Table[]> {
    const schema = database ?? (await this.currentDatabase(!useCache))
    if (!schema) return []
    if (useCache && only !== undefined) {
      const hit = this.metadataCache.get(schema + '\0' + only)
      if (hit && Date.now() - hit.at < METADATA_TTL_MS) return [hit.table]
    }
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
    const now = Date.now()
    if (only !== undefined && !tables.has(only)) {
      this.metadataCache.delete(schema + '\0' + only)
    } else {
      for (const t of tables.values()) {
        this.metadataCache.set(schema + '\0' + t.name, { table: t, at: now })
      }
    }
    return [...tables.values()]
  }

  async rows(sql: string, params: Cell[], strict = false): Promise<Grid> {
    const [rows, fields] = await this.connection
      .promise()
      .execute<RowDataPacket[][]>({ sql, rowsAsArray: true }, params)
    const out = result(DISPLAY_ROWS, strict)
    out.grid.columns = fields.map((f) => f.name)
    out.grid.columnTypes = mysqlColumnTypes(fields)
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

  async executeBatchInsert(table: string, columns: string[], rows: Cell[][]): Promise<void> {
    if (!rows.length) return
    const prefix = `INSERT INTO ${tableRef(this, table)} (${columns.map(quote).join(', ')}) VALUES `
    const tuple = '(' + columns.map(() => '?').join(', ') + ')'
    const batches = batchInsertChunks(columns, rows, 200, 30_000, 512 * 1024)
    for (const batch of batches) {
      const sql = prefix + batch.map(() => tuple).join(', ')
      const params: Cell[] = []
      for (const row of batch) {
        for (const value of row) params.push(value)
      }
      const [info] = await this.connection.promise().execute<ResultSetHeader>(sql, params)
      if (info.affectedRows !== batch.length) {
        throw new Error('实际写入行数不符，请刷新后重试')
      }
      if (info.warningStatus) {
        throw new Error('写入出现 MySQL 警告，已中止操作。请检查类型和字段长度')
      }
    }
  }

  async clear(sql: string) {
    const [info] = await this.connection.promise().query<ResultSetHeader>(sql)
    if (info.warningStatus) throw Error('MySQL 清空表时出现警告，操作已中止')
    return String(info.affectedRows)
  }
  async identity(force = false) {
    if (!force && this.dbKnown && this.selected && this.serverUuid) {
      return JSON.stringify([this.serverUuid, this.selected])
    }
    const [rows] = await this.connection
      .promise()
      .query<RowDataPacket[]>('SELECT DATABASE() AS db, @@server_uuid AS serverId')
    this.selected = String(rows[0].db ?? '')
    this.dbKnown = true
    this.serverUuid = String(rows[0].serverId ?? '')
    if (!this.selected) throw new Error('请先选择 MySQL 数据库')
    return JSON.stringify([this.serverUuid, this.selected])
  }

  async ensureReady() {
    // SERVER_STATUS_IN_TRANS and SERVER_STATUS_AUTOCOMMIT. START TRANSACTION
    // would otherwise implicitly commit SQL the user ran in the editor.
    const [info] = await this.connection.promise().query<ResultSetHeader>('DO 0')
    if ((info.serverStatus & 3) !== 2) throw new Error('请先提交或回滚当前事务，并启用自动提交')
  }

  async close() {
    this.closed = true
    this.online = false
    this.interrupted?.(Error('连接已关闭'))
    this.metadataCache.clear()
    this.dbKnown = false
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
