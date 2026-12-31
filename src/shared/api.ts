import type {
  Profile,
  DbTarget,
  DbObject,
  Grid,
  StatementResult,
  SyncPlan,
  SyncTables,
  DesignChange,
  TableChange,
  TableFormat,
  DesignPlan,
  GroupChange,
  Usage,
  TableDetails,
  DirectoryListing,
  FileChange,
  RemoteText,
  QuickCommand,
  TransferRequest,
  TransferReport,
  Browse,
  TablePage,
  WriteRow,
  RedisEntry,
  RedisChange,
  CancelResult,
} from './types'

export type SyncMode = 'schema' | 'data'
export interface ImportData extends Grid {
  file: string
  totalRows?: number
  snapshotId?: string
}
export interface Services {
  profiles(): Promise<Profile[]>
  groups(): Promise<string[]>
  changeGroup(action: GroupChange): Promise<void>
  save(profile: Profile, remember: boolean, rememberSsh?: boolean): Promise<Profile>
  remove(id: string): Promise<void>
  chooseDb(create: boolean): Promise<string | undefined>
  chooseKey(): Promise<string | undefined>
  chooseCert(label?: string): Promise<string | undefined>
  test(profile: Profile, sshPassword?: string): Promise<void>
  connect(id: string, password?: string, sshPassword?: string): Promise<void>
  disconnect(id: string): Promise<void>
  columns(id: { id: string; database: string }, table: string): Promise<DbObject>
  objects(id: DbTarget): Promise<DbObject[]>
  query(id: DbTarget, sql: string, taskId?: string): Promise<Grid>
  runScript(id: DbTarget, statements: string[], taskId: string): Promise<StatementResult[]>
  cancelTask(taskId: string): Promise<CancelResult>
  changeTable(id: DbTarget, change: TableChange, expected?: string): Promise<DesignPlan>
  exportTable(
    id: DbTarget,
    table: string,
    format: TableFormat,
  ): Promise<{ path: string; rows: number } | undefined>
  design(id: DbTarget, table: string, change: DesignChange, expected?: string): Promise<DesignPlan>
  details(id: DbTarget, table: string): Promise<TableDetails>
  browse(id: DbTarget, options: Browse): Promise<TablePage>
  writeRow(id: DbTarget, change: WriteRow): Promise<void>
  redisEntry(id: string, key: string): Promise<RedisEntry>
  redisChange(id: string, change: RedisChange): Promise<void>
  readImport(): Promise<ImportData | undefined>
  discardImport(snapshotId: string): Promise<void>
  importRows(id: DbTarget, table: string, grid: Grid | { snapshotId: string }): Promise<number>
  exportRows(grid: Grid, format: 'csv' | 'json'): Promise<string | undefined>
  sync(
    source: DbTarget,
    target: DbTarget,
    table: SyncTables,
    mode: SyncMode,
    fingerprint?: string,
  ): Promise<SyncPlan>
  readScript(): Promise<string | undefined>
  saveScript(text: string): Promise<boolean>
  monitor(id: string): Promise<Usage>
  stats(): Promise<{ cpu: number; ram: number; total: number }>
  start(id: string, cols: number, rows: number, termId?: string): Promise<void>
  closeShell(id: string, termId: string): Promise<void>
  quickCommands(): Promise<QuickCommand[]>
  saveCommand(command: QuickCommand): Promise<QuickCommand[]>
  removeCommand(id: string): Promise<QuickCommand[]>
  sendLine(ids: string[], text: string): Promise<void>
  list(id: string, path: string): Promise<DirectoryListing>
  readRemote(id: string, dir: string, name: string, tail: boolean): Promise<RemoteText>
  saveRemote(id: string, dir: string, name: string, text: string, version: string): Promise<RemoteText>
  changeFile(id: string, path: string, change: FileChange): Promise<void>
  localFiles(id: string, folder?: string[], termId?: string, rootId?: string): Promise<DirectoryListing | undefined>
  transfer(id: string, job: TransferRequest): Promise<TransferReport | undefined>
  updateState(): Promise<UpdateState>
  checkUpdate(silent?: boolean): Promise<UpdateState>
  downloadUpdate(): Promise<UpdateState>
  cancelUpdate(): Promise<UpdateState>
  installUpdate(): Promise<void>
  openUpdatePage(): Promise<void>
}
export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'latest'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'
export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl?: string
  assetName?: string
  assetSize?: number
  downloadedBytes: number
  totalBytes: number
  percent: number
  bytesPerSecond: number
  downloadedPath?: string
  canAutoInstall: boolean
  isInstalledBuild: boolean
  checkedAt?: string
  error?: string
}
export type ShellEvent = {
  id: string
  mysqlOnline?: boolean
  termId?: string
  data?: string
  closed?: string
  shellClosed?: string
  progress?: { taskId: string; termId?: string; current: number; total: number; name: string; done?: boolean }
}
export interface Bridge extends Services {
  write(id: string, text: string, termId?: string): void
  resize(id: string, cols: number, rows: number, termId?: string): void
  onShell(callback: (event: ShellEvent) => void): () => void
  onUpdate(callback: (state: UpdateState) => void): () => void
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
  'chooseCert',
  'test',
  'connect',
  'disconnect',
  'objects',
  'columns',
  'query',
  'runScript',
  'cancelTask',
  'changeTable',
  'exportTable',
  'design',
  'details',
  'browse',
  'writeRow',
  'redisEntry',
  'redisChange',
  'readImport',
  'discardImport',
  'importRows',
  'exportRows',
  'sync',
  'readScript',
  'saveScript',
  'monitor',
  'stats',
  'start',
  'closeShell',
  'quickCommands',
  'saveCommand',
  'removeCommand',
  'sendLine',
  'list',
  'readRemote',
  'saveRemote',
  'changeFile',
  'localFiles',
  'transfer',
  'updateState',
  'checkUpdate',
  'downloadUpdate',
  'cancelUpdate',
  'installUpdate',
  'openUpdatePage',
] as const satisfies readonly (keyof Services)[]
export const sampleIds = ['pier-demo', 'pier-replica']
