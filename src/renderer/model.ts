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
export function inspect(p: Profile, o: DbObject) {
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
  return 'SELECT *\nFROM `' + o.name.replaceAll('`', '``') + '`\nLIMIT 100;'
}
export interface Tab {
  id: string
  profile: Profile
  name: string
  code: string
  object?: string
  objectType?: string
  auto?: boolean
  dirty?: boolean
  detached?: boolean
}
export type Ensure = (profile: Profile, pw?: string, sshPassword?: string) => Promise<void>
export const gatewayFor = (p: Profile, profiles: Profile[]) =>
  profiles.find((g) => g.kind === 'ssh' && g.id === p.sshId)
export type Objects = Record<string, DbObject[]>

export function dbTarget(p: Profile) {
  return p.kind === 'mysql' ? { id: p.id, database: p.database } : p.id
}
export const schemaKey = (id: string, db: string) => id + '::' + db
export function objectList(items: Objects, p: Profile) {
  return items[p.kind === 'mysql' ? schemaKey(p.id, p.database) : p.id]
}
