import { parentPort, workerData } from 'node:worker_threads'
import { openSql, syncSql, type SqlSession } from './sql'
import { openNoSql, type NoSqlSession } from './nosql'
import { demoPath, seed } from './demo'
import { sampleIds, type SyncMode } from '../shared/api'
import type { Profile, Grid, Browse, WriteRow, RedisChange } from '../shared/types'

const dir = workerData.dir as string
seed(dir)
const sessions = new Map<string, SqlSession | NoSqlSession>()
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
    if (!sessions.has(p.id)) sessions.set(p.id, await open(p, pipe))
  },
  async disconnect(id: string) {
    const s = sessions.get(id)
    sessions.delete(id)
    await s?.close()
  },
  browse: (id: string, options: Browse) => sql(id).browse(options),
  writeRow: (id: string, change: WriteRow) => sql(id).writeRow(change),
  redisEntry: (id: string, key: string) => redis(id).entry(key),
  redisChange: (id: string, change: RedisChange) => redis(id).change(change),
  objects: (id: string) => session(id).objects(),
  query: (id: string, q: string) => session(id).query(q),
  sync: (id: string, target: string, table: string | string[], mode: SyncMode, fingerprint?: string) =>
    syncSql(sql(id), sql(target), table, mode, fingerprint),
  importRows: (id: string, table: string, grid: Grid) => sql(id).importRows(table, grid.columns, grid.rows),
}

// Serialize operations sharing a connection, including both ends of a sync.
const pending = new Map<string, Promise<void>>()
parentPort!.on(
  'message',
  ({ seq, method, args }: { seq: number; method: keyof typeof handlers; args: any[] }) => {
    const keys =
      method === 'test'
        ? []
        : method === 'sync'
          ? args.slice(0, 2)
          : [method === 'connect' ? args[0].id : args[0]]
    const next = Promise.all(keys.map((id) => pending.get(id))).then(async () => {
      try {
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
