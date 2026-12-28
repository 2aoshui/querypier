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
export interface RemoteFile {
  name: string
  directory: boolean
  size: number
  mtime: number
}
