import { isIPv6 } from 'node:net'
import type { Profile, Grid, DbObject } from '../shared/types'
import { openEs } from './nosqlEs'
import { openRedis } from './nosqlRedis'

export interface NoSqlSession {
  query(text: string): Promise<Grid>
  objects(): Promise<DbObject[]>
  close(): Promise<void>
}

export async function openNoSql(profile: Profile): Promise<NoSqlSession> {
  let host = profile.host.trim()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host || /[\s/?#@\\%\[\]]/.test(host) || (host.includes(':') && !isIPv6(host))) {
    throw new Error('主机只需填写域名或 IP 地址，端口和 TLS 请单独设置')
  }
  if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) {
    throw new Error('端口必须是 1 到 65535 之间的整数')
  }
  if (profile.kind === 'redis') return openRedis({ ...profile, host })
  if (profile.kind === 'es') return openEs({ ...profile, host })
  throw new Error('此连接仅适用于 Redis 和 Elasticsearch')
}
