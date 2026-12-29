import { createClient, RESP_TYPES } from 'redis'
import type { Profile, Grid, Cell } from '../shared/types'
import type { NoSqlSession } from './nosql'
import { redisTools } from './redisTools'
import { cell, MAX_OBJECTS, MAX_ROWS } from './nosqlGrid'
import { buildNodeTls, loadSslMaterials, resolveSslMode } from './tls'

// These commands take ownership of the socket or change the session identity.
const sessionCommands = new Set([
  'AUTH',
  'HELLO',
  'QUIT',
  'SELECT',
  'RESET',
  'MONITOR',
  'CLIENT',
  'SYNC',
  'PSYNC',
  'SUBSCRIBE',
  'SSUBSCRIBE',
  'PSUBSCRIBE',
  'UNSUBSCRIBE',
  'SUNSUBSCRIBE',
  'PUNSUBSCRIBE',
  'MULTI',
  'DISCARD',
  'EXEC',
  'WATCH',
  'UNWATCH',
])

function parseCommand(input: string) {
  const line = input.trim()
  if (!line || /[\r\n]/.test(line)) throw new Error('请每次输入一条 Redis 命令')
  // Double quotes use JSON escaping, so JSON.stringify(key) always round-trips.
  const token = /(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"'][^\s]*)(?=\s|$)\s*/y
  const args: string[] = []
  while (token.lastIndex < line.length) {
    const arg = token.exec(line)?.[0].trimEnd()
    if (arg === undefined) throw new Error('Redis 参数引号未闭合或缺少空格')
    if (arg.startsWith('"')) {
      try {
        args.push(JSON.parse(arg))
      } catch {
        throw new Error('双引号内请使用有效的 JSON 转义')
      }
    } else if (arg.startsWith("'")) {
      args.push(arg.slice(1, -1).replace(/\\(['\\])/g, '$1'))
    } else {
      args.push(arg)
    }
  }
  args[0] = args[0].toUpperCase()
  if (sessionCommands.has(args[0]))
    throw new Error('单条查询模式不支持该会话命令，请通过连接设置切换数据库或账号')
  return args
}

function resultGrid(args: string[], result: unknown): Grid {
  const command = args[0]
  const scan = ['SCAN', 'HSCAN', 'SSCAN', 'ZSCAN'].includes(command)
  const hashPairs =
    command === 'HGETALL' ||
    (command === 'HSCAN' && !args.slice(3).some((arg) => arg.toUpperCase() === 'NOVALUES'))
  const scorePairs =
    command === 'ZSCAN' ||
    (command === 'ZRANGE' && args.slice(4).some((arg) => arg.toUpperCase() === 'WITHSCORES'))
  const prefix: Cell[] = []
  if (scan && Array.isArray(result)) {
    prefix.push(cell(result[0]))
    result = result[1]
  }
  const columns = hashPairs
    ? ['字段', '值']
    : scorePairs
      ? ['成员', '分数']
      : [command === 'SCAN' ? '键' : '结果']
  const values = Array.isArray(result) ? result : [result]
  const rows: Cell[][] = []
  const width = columns.length
  let bytes = 0
  for (let i = 0; i < values.length && rows.length < MAX_ROWS; i += width) {
    const row = [...prefix, cell(values[i])]
    if (width === 2) row.push(cell(values[i + 1]))
    for (const value of row) if (typeof value === 'string') bytes += Buffer.byteLength(value)
    if (bytes > 8 * 1024 * 1024) throw new Error('Redis 结果超过 8 MiB，请减小读取范围')
    rows.push(row)
  }
  // An empty SCAN page may still have a nonzero cursor.
  if (scan && !rows.length) rows.push([...prefix, ...columns.map(() => null)])
  if (scan) columns.unshift('下一游标')
  return { columns, rows, truncated: values.length > MAX_ROWS * width }
}

export async function openRedis(profile: Profile, pipe?: string): Promise<NoSqlSession> {
  const database = profile.database.trim() || '0'
  if (!/^\d+$/.test(database) || !Number.isSafeInteger(Number(database))) {
    throw new Error('Redis 数据库编号必须是非负整数')
  }
  const { host, port } = profile
  const mode = resolveSslMode(profile)
  const tlsConfig = mode === 'disabled' ? undefined : buildNodeTls(mode, host, await loadSslMaterials(profile))
  const settings = { connectTimeout: 8_000, reconnectStrategy: false as const }
  const socket = pipe ? { path: pipe, ...settings } : { host, port, ...settings }
  const client = createClient({
    RESP: 2,
    socket: tlsConfig ? { ...socket, host, tls: true, ...tlsConfig } : { ...socket, tls: false },
    database: Number(database),
    username: profile.user || undefined,
    password: profile.password || undefined,
    disableOfflineQueue: true,
    disableClientInfo: true,
    commandOptions: { typeMapping: { [RESP_TYPES.NUMBER]: String } },
  })
  // Failed operations reject their own promises. Keep idle socket errors off the main process.
  client.on('error', () => {})
  function close() {
    if (client.isOpen) client.destroy()
  }

  // Time out the entire operation, including handshake or a blocking command.
  // Never retry a command implicitly; the server may have applied a write.
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      close()
    }, 15_000)
    try {
      return await operation()
    } catch (error) {
      if (timedOut) throw new Error('Redis 请求超时，连接已断开。写操作请先检查执行结果')
      if (error instanceof Error && /WRONGPASS|NOAUTH/.test(error.message))
        throw new Error('Redis 验证失败，请检查用户名和密码')
      if (!client.isOpen) throw new Error('Redis 连接失败或已断开，请检查主机、端口和 TLS 设置')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    await run(async () => {
      await client.connect()
      if ((await client.ping()) !== 'PONG') throw new Error('Redis 未返回 PONG')
    })
  } catch (error) {
    close()
    throw error
  }

  const tools = redisTools((args) => client.sendCommand(args))
  return {
    redisEntry: (name) => run(() => tools.read(name)),
    redisChange: (change) => run(() => tools.apply(change)),
    async query(text) {
      const args = parseCommand(text)
      return resultGrid(args, await run(() => client.sendCommand(args)))
    },
    async objects() {
      return run(async () => {
        const keys = new Set<string>()
        let cursor = '0'
        for (let page = 0; page < 20; page++) {
          const [next, batch] = await client.sendCommand<[string, string[]]>(['SCAN', cursor, 'COUNT', '100'])
          if (!Array.isArray(batch)) throw new Error('Redis 未返回有效的 SCAN 结果')
          for (const key of batch) {
            if (!key.includes('\uFFFD')) keys.add(key)
            if (keys.size === MAX_OBJECTS) break
          }
          if (next === '0' || keys.size === MAX_OBJECTS) break
          cursor = next
        }
        const objects = await Promise.all(
          [...keys].sort().map(async (name) => ({
            name,
            type: await client.sendCommand<string>(['TYPE', name]),
          })),
        )
        return objects.filter((item) => item.type !== 'none')
      })
    },
    async close() {
      close()
    },
  }
}
