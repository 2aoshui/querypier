import type { DbObject, Profile } from '../shared/types'
import type { Services } from '../shared/api'
import { schemaKey } from './model'

type Entry = {
  list?: DbObject[]
  until: number
  pending?: Promise<void>
  columns: Map<string, Promise<DbObject>>
}
type Target = Pick<Profile, 'id' | 'database'>
// Session-local metadata only. The entry's identity prevents late responses
// from a previous refresh, connection, or schema overwriting newer data.
export class SchemaCache {
  private entries = new Map<string, Entry>()
  constructor(
    private readonly api: Pick<Services, 'objects' | 'columns'>,
    private readonly publish: (key: string, list: DbObject[]) => void,
    private readonly ttl = 120_000,
  ) {}
  clear(id: string) {
    for (const key of this.entries.keys()) if (key.startsWith(id + '::')) this.entries.delete(key)
  }
  expire(id: string) {
    // The active load may itself have triggered the reconnect. Keep its response.
    for (const [key, entry] of this.entries) if (key.startsWith(id + '::')) entry.until = 0
  }
  load(id: string, database: string, force = false): Promise<void> {
    const key = schemaKey(id, database)
    const old = this.entries.get(key)
    if (!force) {
      if (old?.pending) return old.pending
      if (old?.list && old.until > Date.now()) return Promise.resolve()
    }
    const entry: Entry = { until: 0, columns: new Map() }
    this.entries.set(key, entry)
    entry.pending = this.api
      .objects({ id, database })
      .then((list) => {
        if (this.entries.get(key) !== entry) return
        entry.list = list
        entry.until = Date.now() + this.ttl
        this.publish(key, list)
      })
      .catch((e) => {
        if (this.entries.get(key) !== entry) return
        if (old?.list) this.entries.set(key, old)
        else this.entries.delete(key)
        throw e
      })
      .finally(() => {
        entry.pending = undefined
      })
    return entry.pending
  }
  async get({ id, database }: Target, table: string, force = false): Promise<DbObject> {
    await this.load(id, database)
    const key = schemaKey(id, database)
    const entry = this.entries.get(key)
    if (!entry?.list) throw Error('库已刷新，请重新选择表')
    const item = entry.list.find((o) => o.name === table)
    if (!item) throw Error('未找到表，请刷新库')
    if (item.columns && !force) return item
    const pending = entry.columns.get(table)
    if (pending) return pending
    const promise = this.api
      .columns({ id, database }, table)
      .then((result) => {
        if (this.entries.get(key) !== entry) throw Error('连接或库已刷新，请重试')
        this.update({ id, database }, result)
        return result
      })
      .finally(() => entry.columns.delete(table))
    entry.columns.set(table, promise)
    return promise
  }
  update({ id, database }: Target, object: DbObject) {
    const key = schemaKey(id, database)
    const entry = this.entries.get(key)
    const current = entry?.list?.find((o) => o.name === object.name)
    if (!entry?.list || !current) return
    const nextComment = object.comment ?? current.comment
    if (current.comment === nextComment && JSON.stringify(current.columns) === JSON.stringify(object.columns)) return
    entry.list = entry.list.map((o) =>
      o === current ? { ...o, ...(nextComment ? { comment: nextComment } : {}), columns: object.columns } : o,
    )
    this.publish(key, entry.list)
  }
}
export type ReadColumns = SchemaCache['get']
