export type Kind = 'sqlite' | 'mysql' | 'redis' | 'es' | 'ssh'

export type SslMode = 'disabled' | 'preferred' | 'required' | 'verify_ca' | 'verify_identity'

export interface SshTunnel {
  host: string
  port: number
  user: string
  password?: string
  keyFile?: string
  saved?: boolean
}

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
  sslMode?: SslMode
  sslCa?: string
  sslCert?: string
  sslKey?: string
  allowPublicKeyRetrieval?: boolean
  keyFile?: string
  sshId?: string
  sshTunnel?: SshTunnel
  group?: string
  saved?: boolean
}

export type Cell = string | number | null
export type ColumnKind = 'number' | 'text'
export type DbTarget = string | { id: string; database: string }
export interface Grid {
  database?: string
  columns: string[]
  columnTypes?: ColumnKind[]
  rows: Cell[][]
  affected?: number
  truncated?: boolean
}
export interface StatementResult {
  ms: number
  grid?: Grid
  omittedRows?: number
  error?: string
  cancelled?: boolean
}
export interface DbObject {
  active?: boolean
  name: string
  type: string
  comment?: string
  columns?: { name: string; type: string; primary?: boolean; primaryOrder?: number; comment?: string }[]
}
export type SyncTables = string | string[] | { all: true }
export interface TableComparison {
  name: string
  status: 'same' | 'different' | 'sourceOnly' | 'targetOnly' | 'error'
  summary: string
  details: string[]
  changes: number
}
export interface SyncPlan {
  summary: string
  details: string[]
  changes: number
  fingerprint: string
  comparison?: TableComparison[]
}
export interface Field {
  name: string
  type: string
  pk: number
  notNull: boolean
  defaultValue: Cell
  comment?: string
  extra?: string
  generated: boolean
  auto: boolean
}
export type FilterOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'excludes'
  | 'starts'
  | 'ends'
  | 'between'
  | 'null'
  | 'notnull'
export interface FilterRule {
  field: string
  op: FilterOp
  value: string
  end?: string
}
export type DesignChange =
  | {
      op: 'addColumn' | 'editColumn'
      original?: string
      name: string
      type: string
      notNull: boolean
      defaultMode: 'none' | 'literal' | 'now'
      value: string
      comment: string
    }
  | { op: 'dropColumn'; original: string }
  | { op: 'dropIndex'; original: string }
  | { op: 'addIndex' | 'editIndex'; original?: string; name: string; columns: string[]; unique: boolean }
export type NewColumn = { name: string; type: string; primary: boolean; notNull: boolean; auto: boolean }
export type TableChange = { op: 'create'; name: string; columns: NewColumn[] } | { op: 'clear'; name: string }
export type TableFormat = 'sql' | 'csv' | 'json'
export interface DesignPlan {
  rowCount?: string
  statements: string[]
  fingerprint: string
  warning?: string
}
export interface Browse {
  rules?: FilterRule[]
  combine?: 'all' | 'any'
  table: string
  offset: number
  limit: number
  sort?: string
  desc?: boolean
  search?: string
  field?: string
  schemaOnly?: boolean
  refresh?: boolean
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
export interface RemoteText {
  text: string
  version: string
  size: number
  mtime: number
  partial: boolean
}
export interface RemoteFile {
  name: string
  type: 'directory' | 'file' | 'link' | 'special'
  size: number
  mtime: number
  mode?: number
}
export type DirectoryListing = { path: string; files: RemoteFile[]; rootId?: string }
export type FileChange =
  | { op: 'mkdir'; name: string }
  | { op: 'rename'; file: RemoteFile; name: string }
  | { op: 'delete'; file: RemoteFile }
export interface QuickCommand {
  id: string
  group: string
  name: string
  text: string
}
export interface TransferRequest {
  directory: string
  direction: 'up' | 'down'
  names: string[]
  local?: string[]
  rootId?: string
  termId?: string
  taskId?: string
}
export interface TransferReport {
  taskId?: string
  saved: string[]
  errors: string[]
}

export type GroupChange =
  | { op: 'create'; path: string }
  | { op: 'rename'; path: string; to: string }
  | { op: 'delete'; path: string }
  | { op: 'move'; id: string; to: string }
  | { op: 'reorder'; id: string; targetId: string; position: 'before' | 'after' }

export interface Usage {
  cpu: number
  ram: number
  total: number
  available: number
  swap?: { total: number; free: number }
  load?: number[]
  uptime?: number
  network?: { name: string; rx: number; tx: number }[]
  disks: { path: string; free: number; total: number }[]
}
export interface TableDetails {
  ddl: string
  indexes: { name: string; columns: string[]; unique: boolean; locked?: boolean }[]
  database: string
  engine: string
  error?: string
}
export type TaskPhase = 'queued' | 'running' | 'fetching' | 'cancelled' | 'uncertain'
export interface CancelResult {
  cancelled: boolean
  phase: TaskPhase
  note?: string
}
