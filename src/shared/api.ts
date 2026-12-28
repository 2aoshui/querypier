import type {
  Profile,
  DbTarget,
  DbObject,
  Grid,
  SyncPlan,
  DesignChange,
  DesignPlan,
  GroupChange,
  Usage,
  TableDetails,
  DirectoryListing,
  FileChange,
  QuickCommand,
  TransferRequest,
  TransferReport,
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
  groups(): Promise<string[]>
  changeGroup(action: GroupChange): Promise<void>
  save(profile: Profile, remember: boolean): Promise<Profile>
  remove(id: string): Promise<void>
  chooseDb(create: boolean): Promise<string | undefined>
  chooseKey(): Promise<string | undefined>
  test(profile: Profile, sshPassword?: string): Promise<void>
  connect(id: string, password?: string, sshPassword?: string): Promise<void>
  disconnect(id: string): Promise<void>
  objects(id: DbTarget): Promise<DbObject[]>
  query(id: DbTarget, sql: string): Promise<Grid>
  design(id: DbTarget, table: string, change: DesignChange, expected?: string): Promise<DesignPlan>
  details(id: DbTarget, table: string): Promise<TableDetails>
  browse(id: DbTarget, options: Browse): Promise<TablePage>
  writeRow(id: DbTarget, change: WriteRow): Promise<void>
  redisEntry(id: string, key: string): Promise<RedisEntry>
  redisChange(id: string, change: RedisChange): Promise<void>
  readImport(): Promise<ImportData | undefined>
  importRows(id: DbTarget, table: string, grid: Grid): Promise<number>
  exportRows(grid: Grid, format: 'csv' | 'json'): Promise<string | undefined>
  sync(
    source: DbTarget,
    target: DbTarget,
    table: string | string[],
    mode: SyncMode,
    fingerprint?: string,
  ): Promise<SyncPlan>
  readScript(): Promise<string | undefined>
  saveScript(text: string): Promise<boolean>
  monitor(id: string): Promise<Usage>
  stats(): Promise<{ cpu: number; ram: number; total: number }>
  start(id: string, cols: number, rows: number): Promise<void>
  quickCommands(): Promise<QuickCommand[]>
  saveCommand(command: QuickCommand): Promise<QuickCommand[]>
  removeCommand(id: string): Promise<QuickCommand[]>
  sendLine(ids: string[], text: string): Promise<void>
  list(id: string, path: string): Promise<DirectoryListing>
  changeFile(id: string, path: string, change: FileChange): Promise<void>
  localFiles(id: string, folder?: string[]): Promise<DirectoryListing | undefined>
  transfer(id: string, job: TransferRequest): Promise<TransferReport | undefined>
}
export type ShellEvent = {
  id: string
  data?: string
  closed?: string
  progress?: { current: number; total: number; name: string }
}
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
  'groups',
  'changeGroup',
  'save',
  'remove',
  'chooseDb',
  'chooseKey',
  'test',
  'connect',
  'disconnect',
  'objects',
  'query',
  'design',
  'details',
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
  'quickCommands',
  'saveCommand',
  'removeCommand',
  'sendLine',
  'list',
  'changeFile',
  'localFiles',
  'transfer',
] as const satisfies readonly (keyof Services)[]
export const sampleIds = ['pier-demo', 'pier-replica']
