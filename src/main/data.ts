import { parentPort, workerData } from 'node:worker_threads'
import { openSql, syncSql, type SqlSession } from './sql'
import { openNoSql, type NoSqlSession } from './nosql'
import { demoPath, seed } from './demo'
import { sampleIds, type SyncMode } from '../shared/api'
import type { Profile, Grid } from '../shared/types'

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
async function open(profile: Profile) {
  const path = sampleIds.includes(profile.id) ? demoPath(dir, profile.id) : profile.database
  if (profile.kind === 'sqlite' || profile.kind === 'mysql') return openSql(profile, path)
  return openNoSql(profile)
}

const handlers = {
  async test(p: Profile) {
    const s = await open(p)
    await s.close()
  },
  async connect(p: Profile) {
    if (!sessions.has(p.id)) sessions.set(p.id, await open(p))
  },
  async disconnect(id: string) {
    const s = sessions.get(id)
    sessions.delete(id)
    await s?.close()
  },
  objects: (id: string) => session(id).objects(),
  query: (id: string, q: string) => session(id).query(q),
  sync: (id: string, target: string, table: string, mode: SyncMode, fingerprint?: string) =>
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
