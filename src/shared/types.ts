export type Kind = 'sqlite' | 'mysql' | 'redis' | 'es' | 'ssh'

export interface Profile {
  id: string
  name: string
  kind: Kind
  host: string
  port: number
  user: string
  password?: string
  database: string
  tls: boolean
  keyFile?: string
  sshId?: string
  group?: string
  saved?: boolean
}

export type Cell = string | number | null
export interface Grid {
  columns: string[]
  rows: Cell[][]
  affected?: number
  truncated?: boolean
}
export interface DbObject {
  name: string
  type: string
  columns?: { name: string; type: string; primary?: boolean }[]
}
export interface SyncPlan {
  summary: string
  details: string[]
  changes: number
  fingerprint: string
}
export interface Field {
  name: string
  type: string
  pk: number
  notNull: boolean
  defaultValue: Cell
  generated: boolean
  auto: boolean
}
export interface Browse {
  table: string
  offset: number
  limit: number
  sort?: string
  desc?: boolean
  search?: string
  field?: string
}
export interface TablePage extends Grid {
  fields: Field[]
  revision: string
  more: boolean
  readonly?: string
}
export type WriteRow = {
  table: string
  revision: string
} & (
  | { op: 'insert'; fields: Record<string, Cell> }
  | { op: 'update'; original: Cell[]; fields: Record<string, Cell> }
  | { op: 'delete'; original: Cell[] }
)
export interface RedisEntry {
  name: string
  type: string
  ttl: number
  expiresAt?: number
  value?: string
  length?: number
}
export type RedisChange = {
  name: string
  expected?: RedisEntry
  value?: string
  ttl?: number
  remove?: boolean
}
export interface RemoteFile {
  name: string
  directory: boolean
  size: number
  mtime: number
}
