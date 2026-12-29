import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { cpus } from 'node:os'
import type { CancelResult, DbTarget, Profile } from '../shared/types'

interface PendingCall {
  resolve: (r: any) => void
  reject: (e: Error) => void
  taskId?: string
  connectionId?: string
}

interface WorkerSlot {
  readonly isSqlite: boolean
  readonly slotIndex: number
  call<T>(method: string, args: unknown[], meta?: { taskId?: string; connectionId?: string }): Promise<T>
  terminate(reason?: string): Promise<void>
  isAlive(): boolean
}

function targetId(target: DbTarget): string {
  return typeof target === 'string' ? target : target.id
}

const READ_ONLY_QUERY =
  /^\s*(?:SELECT|WITH\b(?![\s\S]*\b(?:INSERT|UPDATE|DELETE|REPLACE)\b)|SHOW|EXPLAIN|DESCRIBE|DESC|PRAGMA|GET|HEAD|PING|INFO|SCAN|MGET|TYPE|TTL|PTTL|EXISTS|HSCAN|HGET|HGETALL|STRLEN|DBSIZE|SCARD|LRANGE|LLEN|SSCAN|ZRANGE|XRANGE|SMEMBERS|ZCARD|HLEN|XINFO)\b/i

export interface WorkerPoolOptions {
  workerPath?: string
  maxSqliteWorkers?: number
}

export function createWorker(dir: string, options: WorkerPoolOptions = {}) {
  const workerPath = options.workerPath ?? join(__dirname, 'data.cjs')
  const maxSqliteWorkers = Math.max(1, options.maxSqliteWorkers ?? Math.min(4, Math.max(2, cpus().length)))
  let seeded = false
  let stopped = false

  function spawnSlot(isSqlite: boolean, slotIndex: number): WorkerSlot {
    const shouldSeed = !seeded
    seeded = true
    const worker = new Worker(workerPath, { workerData: { dir, seed: shouldSeed } })
    let seq = 0
    let alive = true
    let failure: Error | undefined
    const waiting = new Map<number, PendingCall>()

    worker.on('message', ({ seq: id, result, error }) => {
      const job = waiting.get(id)
      waiting.delete(id)
      if (error !== undefined) job?.reject(Error(error))
      else job?.resolve(result)
    })

    function fail(e: Error) {
      alive = false
      failure = e
      for (const job of waiting.values()) job.reject(e)
      waiting.clear()
    }

    worker.on('error', fail)
    worker.on('exit', () => fail(failure ?? Error('数据进程已关闭，请重启 QueryPier')))

    return {
      isSqlite,
      slotIndex,
      isAlive: () => alive && !stopped,
      call<T>(method: string, args: unknown[], meta?: { taskId?: string; connectionId?: string }): Promise<T> {
        return new Promise((resolve, reject) => {
          if (stopped) return reject(Error('数据进程已关闭'))
          if (failure) return reject(failure)
          waiting.set(++seq, { resolve, reject, taskId: meta?.taskId, connectionId: meta?.connectionId })
          worker.postMessage({ seq, method, args, taskId: meta?.taskId })
        })
      },
      async terminate(reason = '任务已取消') {
        alive = false
        failure = Error(reason)
        for (const job of waiting.values()) job.reject(failure)
        waiting.clear()
        await worker.terminate()
      },
    }
  }

  let remoteSlot: WorkerSlot | undefined
  const sqliteSlots: (WorkerSlot | undefined)[] = Array.from({ length: maxSqliteWorkers }, () => undefined)
  const sqlitePinned = new Map<string, number>() // connectionId -> slotIndex
  const slotMembers = new Map<number, Set<string>>() // slotIndex -> Set<connectionId>
  const connectedProfiles = new Map<string, { profile: Profile; pipe?: string }>()
  const activeTasks = new Map<
    string,
    { slot: WorkerSlot; connectionId?: string; isWrite: boolean }
  >()
  const crossLocks = new Map<string, Promise<void>>()

  function ensureRemote(): WorkerSlot {
    if (!remoteSlot || !remoteSlot.isAlive()) {
      remoteSlot = spawnSlot(false, -1)
    }
    return remoteSlot
  }

  function ensureSqliteSlot(index: number): WorkerSlot {
    let slot = sqliteSlots[index]
    if (!slot || !slot.isAlive()) {
      slot = spawnSlot(true, index)
      sqliteSlots[index] = slot
    }
    return slot
  }

  function pickSqliteSlotIndex(): number {
    let best = 0
    let bestCount = Infinity
    for (let i = 0; i < maxSqliteWorkers; i++) {
      const count = slotMembers.get(i)?.size ?? 0
      if (count < bestCount) {
        best = i
        bestCount = count
        if (count === 0) break
      }
    }
    return best
  }

  function slotForConnection(id: string): WorkerSlot {
    const idx = sqlitePinned.get(id)
    if (idx !== undefined) return ensureSqliteSlot(idx)
    return ensureRemote()
  }

  async function respawnSqliteSlot(slotIndex: number, reason: string, excludeId?: string) {
    const old = sqliteSlots[slotIndex]
    sqliteSlots[slotIndex] = undefined
    if (old) await old.terminate(reason).catch(() => {})
    if (stopped) return
    const members = [...(slotMembers.get(slotIndex) ?? [])]
    if (!members.length) return
    const fresh = ensureSqliteSlot(slotIndex)
    for (const memberId of members) {
      if (memberId === excludeId) continue
      const saved = connectedProfiles.get(memberId)
      if (!saved) continue
      await fresh.call('connect', [saved.profile, saved.pipe]).catch(() => {})
    }
  }

  async function withOrderedLocks<T>(ids: string[], fn: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(ids)].sort()
    const previous = ordered.map((id) => crossLocks.get(id) ?? Promise.resolve())
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    for (const id of ordered) crossLocks.set(id, gate)
    try {
      await Promise.all(previous)
      return await fn()
    } finally {
      release()
      for (const id of ordered) {
        if (crossLocks.get(id) === gate) crossLocks.delete(id)
      }
    }
  }

  async function call<T>(method: string, ...args: unknown[]): Promise<T> {
    if (stopped) throw Error('数据进程已关闭')

    if (method === 'test') {
      const profile = args[0] as Profile
      if (profile.kind === 'sqlite') {
        const idx = pickSqliteSlotIndex()
        return ensureSqliteSlot(idx).call<T>('test', args)
      }
      return ensureRemote().call<T>('test', args)
    }

    if (method === 'connect') {
      const profile = args[0] as Profile
      const pipe = args[1] as string | undefined
      connectedProfiles.set(profile.id, { profile, pipe })
      if (profile.kind === 'sqlite') {
        let idx = sqlitePinned.get(profile.id)
        if (idx === undefined) {
          idx = pickSqliteSlotIndex()
          sqlitePinned.set(profile.id, idx)
          let set = slotMembers.get(idx)
          if (!set) {
            set = new Set()
            slotMembers.set(idx, set)
          }
          set.add(profile.id)
        }
        return ensureSqliteSlot(idx).call<T>('connect', args, { connectionId: profile.id })
      }
      return ensureRemote().call<T>('connect', args, { connectionId: profile.id })
    }

    if (method === 'disconnect') {
      const id = String(args[0] ?? '')
      const idx = sqlitePinned.get(id)
      connectedProfiles.delete(id)
      if (idx !== undefined) {
        sqlitePinned.delete(id)
        slotMembers.get(idx)?.delete(id)
        const slot = sqliteSlots[idx]
        if (!slot || !slot.isAlive()) return undefined as T
        const timedOut = Symbol('timeout')
        const discCall = slot.call<T>('disconnect', [id]).catch(() => undefined as T)
        const outcome = await Promise.race([
          discCall,
          new Promise<typeof timedOut>((resolve) => setTimeout(() => resolve(timedOut), 250)),
        ])
        if (outcome === timedOut) {
          await respawnSqliteSlot(idx, '连接已断开', id)
          return undefined as T
        }
        return outcome
      }
      if (!remoteSlot || !remoteSlot.isAlive()) return undefined as T
      return remoteSlot.call<T>('disconnect', [id])
    }

    if (method === 'cancelTask') {
      const taskId = String(args[0] ?? '')
      const entry = activeTasks.get(taskId)
      if (!entry) return { cancelled: false, phase: 'cancelled' } as T
      if (!entry.slot.isAlive()) {
        activeTasks.delete(taskId)
        return { cancelled: true, phase: entry.isWrite ? 'uncertain' : 'cancelled' } as T
      }
      if (!entry.slot.isSqlite) {
        return entry.slot.call<T>('cancelTask', [taskId])
      }
      const timedOut = Symbol('timeout')
      const cancelCall = entry.slot.call<CancelResult>('cancelTask', [taskId])
      // Prevent unhandled rejection if terminating the blocked slot rejects cancelCall.
      cancelCall.catch(() => {})
      const outcome = await Promise.race([
        cancelCall,
        new Promise<typeof timedOut>((resolve) => setTimeout(() => resolve(timedOut), 150)),
      ])
      if (outcome !== timedOut) return outcome as T
      // Synchronous SQLite execution blocked the worker's event loop: terminate & respawn this slot.
      const reason = entry.isWrite
        ? '写入任务已请求停止，请核对服务端实际执行结果，切勿自动重试'
        : '任务已取消'
      await respawnSqliteSlot(entry.slot.slotIndex, reason)
      activeTasks.delete(taskId)
      return {
        cancelled: true,
        phase: entry.isWrite ? 'uncertain' : 'cancelled',
        note: entry.isWrite
          ? '写入任务已强制停止，请核对数据状态，切勿自动重试'
          : '已中止耗时 SQLite 查询并恢复连接',
      } as T
    }

    if (method === 'sync') {
      const srcTarget = args[0] as DbTarget
      const dstTarget = args[1] as DbTarget
      const srcId = targetId(srcTarget)
      const dstId = targetId(dstTarget)
      const srcSlot = slotForConnection(srcId)
      const dstSlot = slotForConnection(dstId)
      if (srcSlot === dstSlot) {
        return srcSlot.call<T>('sync', args)
      }
      // Cross-worker SQLite sync: lock both connection IDs in deterministic sorted order.
      return withOrderedLocks([srcId, dstId], async () => {
        const srcInfo = connectedProfiles.get(srcId)
        if (!srcInfo) throw Error('连接已关闭，请重新连接')
        await srcSlot.call('ensureReady', [srcId])
        return dstSlot.call<T>('syncExternal', [srcInfo.profile, dstTarget, args[2], args[3], args[4]])
      })
    }

    if (method === 'query') {
      const target = args[0] as DbTarget
      const sqlText = String(args[1] ?? '')
      const taskId = typeof args[2] === 'string' && args[2] ? args[2] : undefined
      const id = targetId(target)
      const slot = slotForConnection(id)
      const isWrite = !READ_ONLY_QUERY.test(sqlText)
      if (taskId) activeTasks.set(taskId, { slot, connectionId: id, isWrite })
      try {
        return await slot.call<T>('query', [target, sqlText], { taskId, connectionId: id })
      } finally {
        if (taskId) activeTasks.delete(taskId)
      }
    }

    const id = targetId(args[0] as DbTarget)
    const slot = slotForConnection(id)
    return slot.call<T>(method, args, { connectionId: id })
  }

  return {
    async stop() {
      stopped = true
      const stops: Promise<void>[] = []
      if (remoteSlot) stops.push(remoteSlot.terminate('数据进程已关闭'))
      for (const slot of sqliteSlots) {
        if (slot) stops.push(slot.terminate('数据进程已关闭'))
      }
      await Promise.allSettled(stops)
    },
    call,
  }
}
