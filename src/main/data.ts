import { parentPort, workerData } from 'node:worker_threads'
import { openSql, syncSql, type SqlSession } from './sql'
import { openNoSql, type NoSqlSession } from './nosql'
import { demoPath, seed } from './demo'
import { sampleIds, type SyncMode } from '../shared/api'
import type {
  TableChange,
  TableFormat,
  DesignChange,
  Profile,
  DbTarget,
  Grid,
  Browse,
  WriteRow,
  RedisChange,
} from '../shared/types'

const dir = workerData.dir as string
seed(dir)
const sessions = new Map<string, SqlSession | NoSqlSession>()
const siblingSessions = new Map<string, (database: string) => Promise<SqlSession>>()
function session(id: string) {
  const s = sessions.get(id)
  if (!s) throw Error('连接已关闭，请重新连接')
  return s
}
function sql(id: string) {
  const s = session(id)
  if (!('importRows' in s)) throw Error('请选择 MySQL 或 SQLite 连接')
  return s
}
function redis(id: string) {
  const s = session(id)
  if (!('redisEntry' in s) || !s.redisEntry || !s.redisChange) throw Error('请先连接 Redis')
  return { entry: s.redisEntry, change: s.redisChange }
}
async function open(profile: Profile, pipe?: string) {
  if (!!profile.sshId !== !!pipe) throw Error('未能建立预期的 SSH 隧道')
  const path = sampleIds.includes(profile.id) ? demoPath(dir, profile.id) : profile.database
  if (profile.kind === 'sqlite' || profile.kind === 'mysql') return openSql(profile, path, pipe)
  return openNoSql(profile, pipe)
}

const handlers = {
  async test(p: Profile, pipe?: string) {
    const s = await open(p, pipe)
    await s.close()
  },
  async connect(p: Profile, pipe?: string) {
    if (!sessions.has(p.id)) {
      sessions.set(p.id, await open(p, pipe))
      if (p.kind === 'mysql') siblingSessions.set(p.id, (database) => openSql({ ...p, database }, '', pipe))
    }
  },
  async disconnect(id: string) {
    const s = sessions.get(id)
    sessions.delete(id)
    siblingSessions.delete(id)
    await s?.close()
  },
  changeTable: (id: string, change: TableChange, expected?: string) => sql(id).changeTable(change, expected),
  exportTable: (id: string, table: string, format: TableFormat, path: string) =>
    sql(id).exportTable(table, format, path),
  design: (id: string, table: string, change: DesignChange, expected?: string) =>
    sql(id).design(table, change, expected),
  details: (id: string, table: string) => sql(id).details(table),
  browse: (id: string, options: Browse) => sql(id).browse(options),
  writeRow: (id: string, change: WriteRow) => sql(id).writeRow(change),
  redisEntry: (id: string, key: string) => redis(id).entry(key),
  redisChange: (id: string, change: RedisChange) => redis(id).change(change),
  columns: async (id: string, table: string, schema?: string) => {
    if (!schema || !table) throw Error('缺少库名或表名')
    const item = (await sql(id).objects(schema, table)).find((o) => o.name === table)
    if (!item) throw Error('找不到该表，请刷新库')
    return item
  },
  objects: (id: string, schema?: string) => {
    const instance = session(id)
    return 'tree' in instance ? instance.tree(schema) : instance.objects()
  },
  query: (id: string, q: string, unbound?: boolean) =>
    unbound ? sql(id).query(q, true) : session(id).query(q),
  sync: (id: string, target: string, table: string | string[], mode: SyncMode, fingerprint?: string) =>
    syncSql(sql(id), sql(target), table, mode, fingerprint),
  importRows: (id: string, table: string, grid: Grid) => sql(id).importRows(table, grid.columns, grid.rows),
}

// Serialize operations sharing a connection, including both ends of a sync.
const pending = new Map<string, Promise<void>>()
parentPort!.on(
  'message',
  ({ seq, method, args }: { seq: number; method: keyof typeof handlers; args: any[] }) => {
    const targets: DbTarget[] =
      method === 'test'
        ? []
        : method === 'sync'
          ? args.slice(0, 2)
          : [method === 'connect' ? args[0].id : args[0]]
    const keys = targets.map((target) => (typeof target === 'string' ? target : target.id))
    const next = Promise.all(keys.map((id) => pending.get(id))).then(async () => {
      try {
        // Scope schema selection and the following operation to the same connection queue slot.
        // Expanding a schema reads its metadata without changing the interactive session.
        if (method === 'sync' && keys[0] === keys[1]) {
          const [from, to] = targets
          const sibling = siblingSessions.get(keys[0])
          if (
            !sibling ||
            typeof from === 'string' ||
            typeof to === 'string' ||
            !from.database ||
            !to.database ||
            from.database === to.database
          )
            throw Error('请选择两个不同的数据库')
          const source = sql(from.id)
          await source.select(from.database)
          const target = await sibling(to.database)
          try {
            const result = await syncSql(source, target, args[2], args[3], args[4])
            parentPort!.postMessage({ seq, result })
          } finally {
            await target.close().catch(() => {})
          }
          return
        }
        for (const [i, target] of targets.entries()) {
          if (typeof target === 'string') continue
          args[i] = target.id
          if (method === 'objects' || method === 'columns') args.push(target.database)
          else if (target.database) await sql(target.id).select(target.database)
          else if (method === 'query') args.push(true)
          else throw Error('请先选择 MySQL 数据库')
        }
        const result = await Reflect.apply(handlers[method], null, args)
        parentPort!.postMessage({ seq, result })
      } catch (e) {
        parentPort!.postMessage({ seq, error: e instanceof Error ? e.message : String(e) })
      } finally {
        for (const id of keys) if (pending.get(id) === next) pending.delete(id)
      }
    })
    for (const id of keys) pending.set(id, next)
  },
)
