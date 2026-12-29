import { isIPv6 } from 'node:net'
import type { Profile, Grid, DbObject, RedisEntry, RedisChange } from '../shared/types'
import { openEs } from './nosqlEs'
import { openRedis } from './nosqlRedis'

export interface NoSqlSession {
  query(text: string, signal?: AbortSignal): Promise<Grid>
  objects(): Promise<DbObject[]>
  redisEntry?(name: string): Promise<RedisEntry>
  redisChange?(change: RedisChange): Promise<void>
  close(): Promise<void>
}

export async function openNoSql(profile: Profile, pipe?: string): Promise<NoSqlSession> {
  let host = profile.host.trim()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host || /[\s/?#@\\%\[\]]/.test(host) || (host.includes(':') && !isIPv6(host))) {
    throw new Error('主机只需填写域名或 IP 地址，端口和 TLS 请单独设置')
  }
  if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) {
    throw new Error('端口必须是 1 到 65535 之间的整数')
  }
  if (profile.kind === 'redis') return openRedis({ ...profile, host }, pipe)
  if (profile.kind === 'es') return openEs({ ...profile, host }, pipe)
  throw new Error('此连接仅适用于 Redis 和 Elasticsearch')
}
