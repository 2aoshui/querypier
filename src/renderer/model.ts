import type { Kind, Profile, DbObject } from '../shared/types'

export const engines: Record<Kind, { label: string; port: number; color: string; hint: string }> = {
  ssh: { label: 'SSH', port: 22, color: '#858bf6', hint: '终端与 SFTP 文件管理' },
  mysql: { label: 'MySQL', port: 3306, color: '#48a7ee', hint: 'SQL 查询、导入和同步' },
  redis: { label: 'Redis', port: 6379, color: '#f47272', hint: '浏览键与执行命令' },
  es: { label: 'Elasticsearch', port: 9200, color: '#e4ad51', hint: '索引与 Query DSL' },
  sqlite: { label: 'SQLite', port: 0, color: '#48c6be', hint: '打开或新建本地数据库' },
}
export const isSql = (p: Profile) => p.kind === 'mysql' || p.kind === 'sqlite'
export const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method .*?: (?:Error: )?/, '')
export type Notify = (message: string, error?: boolean) => void
export const demoQuery = `SELECT order_no, customer, city, channel,
       amount, status, created_at
FROM orders
ORDER BY created_at DESC
LIMIT 100;`
export function initial(p: Profile) {
  switch (p.kind) {
    case 'es':
      return 'GET /_cat/indices?format=json'
    case 'redis':
      return 'SCAN 0 MATCH * COUNT 100'
    case 'mysql':
      return p.database ? 'SHOW TABLES;' : 'SHOW DATABASES;'
    case 'sqlite':
      return p.id === 'pier-demo'
        ? demoQuery
        : "SELECT name, type FROM sqlite_schema\nWHERE type IN ('table', 'view');"
    default:
      return ''
  }
}
export type TableDefaults = { limit: number; desc: boolean }
export const tableDefaults: TableDefaults = { limit: 20, desc: true }
export const pageSizes = [20, 50, 100, 200, 500]
export function inspect(p: Profile, o: DbObject, defaults = tableDefaults, field?: string) {
  if (p.kind === 'es')
    return (
      'POST /' + encodeURIComponent(o.name) + '/_search\n{\n  "size": 50,\n  "query": { "match_all": {} }\n}'
    )
  if (p.kind === 'redis') {
    const key = JSON.stringify(o.name)
    const cmds: Record<string, string> = {
      string: 'GET ' + key,
      hash: 'HSCAN ' + key + ' 0 COUNT 100',
      list: 'LRANGE ' + key + ' 0 99',
      set: 'SSCAN ' + key + ' 0 COUNT 100',
      zset: 'ZRANGE ' + key + ' 0 99 WITHSCORES',
      stream: 'XRANGE ' + key + ' - + COUNT 100',
    }
    return Object.hasOwn(cmds, o.type) ? cmds[o.type] : 'TYPE ' + key
  }
  const quote = (name: string) => '`' + name.replaceAll('`', '``') + '`'
  const keys = (o.columns ?? [])
    .filter((c) => c.primary)
    .sort((a, b) => (a.primaryOrder ?? 0) - (b.primaryOrder ?? 0))
  const order = keys.map((c) => quote(c.name) + (defaults.desc ? ' DESC' : ' ASC')).join(', ')
  const limit = pageSizes.includes(defaults.limit) ? defaults.limit : tableDefaults.limit
  return (
    'SELECT ' +
    (field ? quote(field) : '*') +
    '\nFROM ' +
    quote(o.name) +
    (order ? '\nORDER BY ' + order : '') +
    '\nLIMIT ' +
    limit +
    ';'
  )
}
export type TableRequest = {
  view: '数据' | '字段' | '索引' | 'DDL'
  field?: string
  transfer?: 'data' | 'schema' | 'import'
}
export interface Tab {
  request?: TableRequest
  revision?: number
  pageSize?: number
  pinned?: boolean
  id: string
  profile: Profile
  name: string
  code: string
  object?: string
  objectType?: string
  auto?: boolean
  dirty?: boolean
  running?: boolean
  detached?: boolean
  disconnected?: string
  reconnectSeq?: number
}
export type Ensure = (profile: Profile, pw?: string, sshPassword?: string) => Promise<void>
export const gatewayFor = (p: Profile, profiles: Profile[]) =>
  profiles.find((g) => g.kind === 'ssh' && g.id === p.sshId)
export const gatewayLabel = (p: Profile, profiles: Profile[]) =>
  p.sshId
    ? gatewayFor(p, profiles)?.name
    : p.sshTunnel
      ? `${p.sshTunnel.host}:${p.sshTunnel.port}`
      : undefined
export function effectiveSslMode(p: Pick<Profile, 'kind' | 'tls' | 'sslMode'>): import('../shared/types').SslMode {
  if (p.sslMode) return p.kind !== 'mysql' && p.sslMode === 'preferred' ? 'required' : p.sslMode
  if (p.tls) return 'verify_identity'
  return p.kind === 'mysql' ? 'preferred' : 'disabled'
}
export type Objects = Record<string, DbObject[]>

export function dbTarget(p: Profile) {
  return p.kind === 'mysql' ? { id: p.id, database: p.database } : p.id
}
export const schemaKey = (id: string, db: string) => id + '::' + db
export function objectList(items: Objects, p: Profile) {
  return items[p.kind === 'mysql' ? schemaKey(p.id, p.database) : p.id]
}
