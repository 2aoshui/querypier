import type {
  Profile,
  DbObject,
  Grid,
  SyncPlan,
  RemoteFile,
  Browse,
  TablePage,
  WriteRow,
  RedisEntry,
  RedisChange,
} from './types'

export type SyncMode = 'schema' | 'data'
export interface ImportData extends Grid {
  file: string
}
export interface Services {
  profiles(): Promise<Profile[]>
  save(profile: Profile, remember: boolean): Promise<Profile>
  remove(id: string): Promise<void>
  chooseDb(create: boolean): Promise<string | undefined>
  chooseKey(): Promise<string | undefined>
  test(profile: Profile, sshPassword?: string): Promise<void>
  connect(id: string, password?: string, sshPassword?: string): Promise<void>
  disconnect(id: string): Promise<void>
  objects(id: string): Promise<DbObject[]>
  query(id: string, sql: string): Promise<Grid>
  browse(id: string, options: Browse): Promise<TablePage>
  writeRow(id: string, change: WriteRow): Promise<void>
  redisEntry(id: string, key: string): Promise<RedisEntry>
  redisChange(id: string, change: RedisChange): Promise<void>
  readImport(): Promise<ImportData | undefined>
  importRows(id: string, table: string, grid: Grid): Promise<number>
  exportRows(grid: Grid, format: 'csv' | 'json'): Promise<string | undefined>
  sync(
    source: string,
    target: string,
    table: string | string[],
    mode: SyncMode,
    fingerprint?: string,
  ): Promise<SyncPlan>
  readScript(): Promise<string | undefined>
  saveScript(text: string): Promise<boolean>
  monitor(id: string): Promise<{ cpu: number; ram: number }>
  stats(): Promise<{ cpu: number; ram: number; total: number }>
  start(id: string, cols: number, rows: number): Promise<void>
  list(id: string, path: string): Promise<{ path: string; files: RemoteFile[] }>
  transfer(id: string, path: string, direction: 'up' | 'down'): Promise<string | undefined>
}
export type ShellEvent = { id: string; data?: string; closed?: string }
export interface Bridge extends Services {
  write(id: string, text: string): void
  resize(id: string, cols: number, rows: number): void
  onShell(callback: (event: ShellEvent) => void): () => void
  window(action: 'close' | 'minimize' | 'maximize' | 'reload' | 'inspect'): void
}
declare global {
  interface Window {
    pier: Bridge
  }
}
export const calls = [
  'profiles',
  'save',
  'remove',
  'chooseDb',
  'chooseKey',
  'test',
  'connect',
  'disconnect',
  'objects',
  'query',
  'browse',
  'writeRow',
  'redisEntry',
  'redisChange',
  'readImport',
  'importRows',
  'exportRows',
  'sync',
  'readScript',
  'saveScript',
  'monitor',
  'stats',
  'start',
  'list',
  'transfer',
] as const satisfies readonly (keyof Services)[]
export const sampleIds = ['pier-demo', 'pier-replica']
