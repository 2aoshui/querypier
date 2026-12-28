import type { TableDetails } from '../shared/types'
import { quote, type Driver } from './sqlDriver'

// Always read the server's definition. The additive synchronization plan is intentionally incomplete.
export async function details(db: Driver, name: string): Promise<TableDetails> {
  const table = (await db.catalog(undefined, name)).find((t) => t.name === name)
  if (!table) throw Error('找不到该表或视图，请刷新对象列表')
  const view = table.type === 'view'
  const engine = view ? '视图' : table.engine
  const result: TableDetails = { engine, database: 'main', ddl: '', indexes: [] }
  if (db.kind === 'mysql') {
    const database = (await db.query('SELECT DATABASE()')).rows[0]?.[0]
    if (!database) throw Error('请先选择数据库')
    result.database = String(database)
    const ref = quote(result.database) + '.' + quote(name)
    result.ddl = String(
      (await db.query('SHOW CREATE ' + (view ? 'VIEW ' : 'TABLE ') + ref)).rows[0]?.[1] ?? '',
    )
    if (!view) {
      try {
        const grid = await db.query('SHOW INDEX FROM ' + ref)
        const groups = new Map<string, { unique: boolean; columns: string[]; locked?: boolean }>()
        for (const row of grid.rows) {
          const get = (col: string) => row[grid.columns.indexOf(col)]
          const key = String(get('Key_name'))
          const entry = groups.get(key) ?? {
            locked: false,
            unique: Number(get('Non_unique')) === 0,
            columns: [] as string[],
          }
          if (
            key === 'PRIMARY' ||
            get('Column_name') == null ||
            get('Sub_part') != null ||
            get('Collation') === 'D' ||
            get('Index_type') !== 'BTREE' ||
            get('Visible') === 'NO' ||
            get('Index_comment')
          )
            entry.locked = true
          entry.columns[Number(get('Seq_in_index')) - 1] = String(
            get('Column_name') ?? get('Expression') ?? '表达式',
          )
          groups.set(key, entry)
        }
        result.indexes = Array.from(groups, ([name, entry]) => ({ name, ...entry }))
        if (grid.truncated) result.error = '索引过多，列表已截断'
      } catch (e) {
        result.error = '无法读取索引 · ' + (e instanceof Error ? e.message : String(e))
      }
    }
  } else {
    const schema = await db.rows(
      "SELECT sql FROM main.sqlite_schema WHERE name=? AND type IN ('table','view')",
      [name],
    )
    result.ddl = String(schema.rows[0]?.[0] ?? '')
    if (!view) {
      const rows = await db.rows(
        `SELECT i.name, i."unique", c.name, i.origin, i.partial, c.desc, c.coll FROM pragma_index_list(?, 'main') AS i
       JOIN pragma_index_xinfo(i.name, 'main') AS c ON c.key=1 ORDER BY i.seq,c.seqno`,
        [name],
      )
      for (const [key, unique, col, origin, partial, desc, coll] of rows.rows) {
        const last = result.indexes.at(-1)
        const column = String(col ?? '表达式')
        const locked = origin !== 'c' || !!partial || !!desc || coll !== 'BINARY' || !col
        if (last?.name === key && last) {
          last.columns.push(column)
          last.locked ||= locked
        } else result.indexes.push({ name: String(key), unique: !!unique, columns: [column], locked })
      }
      if (rows.truncated) result.error = '索引过多，列表已截断'
    }
  }
  if (!result.ddl) throw Error('数据库未返回建表语句')
  return result
}
