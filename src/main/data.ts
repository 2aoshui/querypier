import { parentPort, workerData } from 'node:worker_threads'
import { openSql, syncSql, type SqlSession } from './sql'
import { mayWrite, runSqlScript } from './query-script'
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
  SyncTables,
  Browse,
  WriteRow,
  RedisChange,
  CancelResult,
  TaskPhase,
} from '../shared/types'

const dir = workerData.dir as string
if (workerData.seed !== false) seed(dir)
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
  if (Boolean(profile.sshId || profile.sshTunnel) !== Boolean(pipe)) throw Error('未能建立预期的 SSH 隧道')
  const path = sampleIds.includes(profile.id) ? demoPath(dir, profile.id) : profile.database
  if (profile.kind === 'sqlite' || profile.kind === 'mysql') return openSql(profile, path, pipe)
  return openNoSql(profile, pipe)
}

function isWriteTask(method: string, args: unknown[]): boolean {
  if (method === 'query' || method === 'runScript') return mayWrite(args[1])
  return ['writeRow', 'design', 'changeTable', 'importRows', 'sync', 'syncExternal', 'redisChange'].includes(
    method,
  )
}

const handlers = {
  async test(p: Profile, pipe?: string) {
    const s = await open(p, pipe)
    await s.close()
  },
  async connect(p: Profile, pipe?: string) {
    if (!sessions.has(p.id)) {
      const instance = await open(p, pipe)
      if (activeByKey.get(p.id)?.cancelled) {
        await instance.close()
        throw Error('连接已取消')
      }
      sessions.set(p.id, instance)
      if ('mysql' in instance && instance.mysql) {
        instance.mysql.onState = (online) => {
          if (sessions.get(p.id) === instance) parentPort!.postMessage({ mysql: { id: p.id, online } })
        }
        siblingSessions.set(p.id, (database) => openSql({ ...p, database }, '', pipe))
      }
    }
  },
  async disconnect(id: string) {
    const s = sessions.get(id)
    sessions.delete(id)
    siblingSessions.delete(id)
    await s?.close()
  },
  ensureReady: (id: string) => sql(id).ensureReady(),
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
  query: (id: string, q: string, unbound?: boolean, signal?: AbortSignal) => {
    const instance = session(id)
    if (unbound) return sql(id).query(q, true, signal)
    return 'importRows' in instance ? instance.query(q, false, signal) : instance.query(q, signal)
  },
  runScript: (id: string, statements: string[], unbound: boolean, signal: AbortSignal) =>
    runSqlScript(sql(id), statements, unbound, signal),
  sync: (id: string, target: string, table: SyncTables, mode: SyncMode, fingerprint?: string) =>
    syncSql(sql(id), sql(target), table, mode, fingerprint),
  syncExternal: async (
    sourceProfile: Profile,
    targetId: string,
    table: SyncTables,
    mode: SyncMode,
    fingerprint?: string,
  ) => {
    const src = await open(sourceProfile)
    if (!('importRows' in src)) {
      await src.close().catch(() => {})
      throw Error('请选择 MySQL 或 SQLite 连接')
    }
    try {
      return await syncSql(src, sql(targetId), table, mode, fingerprint)
    } finally {
      await src.close().catch(() => {})
    }
  },
  importRows: (id: string, table: string, grid: Grid) => sql(id).importRows(table, grid.columns, grid.rows),
}

interface QueuedTask {
  seq: number
  taskId?: string
  method: keyof typeof handlers
  args: any[]
  targets: DbTarget[]
  keys: string[]
  phase: TaskPhase
  isWrite: boolean
  cancelled: boolean
  controller: AbortController
}

const queues = new Map<string, QueuedTask[]>()
const activeByKey = new Map<string, QueuedTask>()
const tasksById = new Map<string, QueuedTask>()

setInterval(() => {
  for (const [id, instance] of sessions) {
    if (!activeByKey.has(id) && 'mysql' in instance) instance.mysql?.keepAlive()
  }
}, 30_000).unref()

function reply(seq: number, result?: unknown, error?: string) {
  if (error !== undefined) parentPort!.postMessage({ seq, error })
  else parentPort!.postMessage({ seq, result })
}

function removeFromQueues(task: QueuedTask) {
  for (const key of task.keys) {
    const q = queues.get(key)
    if (!q) continue
    const idx = q.indexOf(task)
    if (idx !== -1) q.splice(idx, 1)
    if (!q.length) queues.delete(key)
  }
}

function rejectQueued(id: string, reason: string) {
  for (const task of [...(queues.get(id) ?? [])]) {
    removeFromQueues(task)
    if (task.taskId) tasksById.delete(task.taskId)
    task.cancelled = true
    task.phase = 'cancelled'
    reply(task.seq, undefined, reason)
  }
}

function canStart(task: QueuedTask): boolean {
  for (const key of task.keys) {
    if (activeByKey.has(key)) return false
    const q = queues.get(key)
    if (!q || q[0] !== task) return false
  }
  return true
}

async function runTask(task: QueuedTask) {
  task.phase = 'running'
  try {
    const { method, args, targets, keys } = task
    if (method !== 'connect') {
      for (const id of keys) {
        const instance = session(id)
        if ('mysql' in instance && instance.mysql) {
          const userSqlOrWrite = method === 'query' || method === 'runScript' || task.isWrite
          try {
            await instance.mysql.prepareTask(userSqlOrWrite, task.controller.signal)
          } catch (error) {
            // Queued statements may depend on the same lost transaction.
            if (!task.cancelled) rejectQueued(id, (error as Error).message)
            throw error
          }
          if (task.cancelled) throw Error('任务已取消')
        }
      }
    }
    if (method === 'sync' && keys.length === 1) {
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
        reply(task.seq, result)
      } finally {
        await target.close().catch(() => {})
      }
      return
    }
    if (method === 'syncExternal') {
      const target = args[1] as DbTarget
      if (typeof target !== 'string') {
        args[1] = target.id
        if (target.database) await sql(target.id).select(target.database)
        else throw Error('请先选择 MySQL 数据库')
      }
      const result = await handlers.syncExternal(args[0], args[1], args[2], args[3], args[4])
      reply(task.seq, result)
      return
    }
    let unbound = false
    for (const [i, target] of targets.entries()) {
      if (typeof target === 'string') continue
      args[i] = target.id
      if (method === 'objects' || method === 'columns') args.push(target.database)
      else if (target.database) await sql(target.id).select(target.database)
      else if (method === 'query' || method === 'runScript') unbound = true
      else throw Error('请先选择 MySQL 数据库')
    }
    if (task.cancelled) throw Error('任务已取消')
    task.phase = 'fetching'
    let result: unknown
    if (method === 'query' || method === 'runScript') {
      result = await handlers[method](args[0], args[1], unbound, task.controller.signal)
    } else {
      result = await Reflect.apply(handlers[method], null, args)
    }
    reply(task.seq, result)
  } catch (e) {
    const msg =
      task.cancelled && task.isWrite
        ? '写入任务已请求停止，请核对服务端实际执行结果，切勿自动重试'
        : task.cancelled
          ? '任务已取消'
          : e instanceof Error
            ? e.message
            : String(e)
    reply(task.seq, undefined, msg)
  } finally {
    if (task.taskId) tasksById.delete(task.taskId)
    for (const key of task.keys) {
      if (activeByKey.get(key) === task) activeByKey.delete(key)
    }
    pump()
  }
}

function pump() {
  const checked = new Set<QueuedTask>()
  for (const q of queues.values()) {
    const head = q[0]
    if (!head || checked.has(head)) continue
    checked.add(head)
    if (canStart(head)) {
      removeFromQueues(head)
      for (const key of head.keys) activeByKey.set(key, head)
      void runTask(head)
    }
  }
}

function handleCancel(taskId: string): CancelResult {
  const task = tasksById.get(taskId)
  if (!task) return { cancelled: false, phase: 'cancelled' }
  if (task.phase === 'queued') {
    removeFromQueues(task)
    tasksById.delete(taskId)
    task.cancelled = true
    task.phase = 'cancelled'
    reply(task.seq, undefined, '任务已取消')
    pump()
    return { cancelled: true, phase: 'cancelled' }
  }
  task.cancelled = true
  task.phase = task.isWrite ? 'uncertain' : 'cancelled'
  task.controller.abort()
  return {
    cancelled: true,
    phase: task.phase,
    ...(task.isWrite
      ? { note: '写入任务已请求停止，请核对服务端实际执行结果，切勿自动重试' }
      : {}),
  }
}

async function handleImmediateDisconnect(seq: number, id: string) {
  // Remove all queued tasks waiting on this connection immediately without waiting.
  rejectQueued(id, '连接已断开')
  const active = activeByKey.get(id)
  if (active) {
    active.cancelled = true
    active.phase = active.isWrite ? 'uncertain' : 'cancelled'
    active.controller.abort()
  }
  try {
    await handlers.disconnect(id)
    reply(seq, undefined)
  } catch (e) {
    reply(seq, undefined, e instanceof Error ? e.message : String(e))
  } finally {
    pump()
  }
}

parentPort!.on(
  'message',
  ({ seq, method, args, taskId }: { seq: number; method: string; args: any[]; taskId?: string }) => {
    if (method === 'cancelTask') {
      reply(seq, handleCancel(String(args[0] ?? '')))
      return
    }
    if (method === 'disconnect') {
      void handleImmediateDisconnect(seq, String(args[0] ?? ''))
      return
    }
    if (method === 'test') {
      void handlers
        .test(args[0], args[1])
        .then(
          (res) => reply(seq, res),
          (e) => reply(seq, undefined, e instanceof Error ? e.message : String(e)),
        )
      return
    }

    const typedMethod = method as keyof typeof handlers
    const targets: DbTarget[] =
      typedMethod === 'sync'
        ? args.slice(0, 2)
        : typedMethod === 'syncExternal'
          ? [args[1]]
          : [typedMethod === 'connect' ? args[0].id : args[0]]
    const keys = [...new Set(targets.map((target) => (typeof target === 'string' ? target : target.id)))].sort()

    const task: QueuedTask = {
      seq,
      taskId,
      method: typedMethod,
      args,
      targets,
      keys,
      phase: 'queued',
      isWrite: isWriteTask(typedMethod, args),
      cancelled: false,
      controller: new AbortController(),
    }
    if (taskId) tasksById.set(taskId, task)
    for (const key of keys) {
      let q = queues.get(key)
      if (!q) {
        q = []
        queues.set(key, q)
      }
      q.push(task)
    }
    pump()
  },
)
