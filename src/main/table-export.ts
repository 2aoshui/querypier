import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Cell, TableFormat } from '../shared/types'
import { csvRows } from './files'
import { quote, tableRef, type Driver } from './sqlDriver'
import { details } from './table-details'

// The destination is chosen by the native save dialog. Never leave a partial
// export in place of an existing file or move a large result through IPC.
export async function exportTable(db: Driver, name: string, format: TableFormat, path: string) {
  if (!['sql', 'csv', 'json'].includes(format)) throw Error('不支持此格式')
  if (db.kind === 'sqlite' && resolve(db.path).toLowerCase() === resolve(path).toLowerCase())
    throw Error('不能覆盖当前数据库')
  const temp = join(dirname(path), '.querypier-' + randomUUID() + '.tmp')
  const table = (await db.catalog(undefined, name)).find((t) => t.name === name)
  if (!table || !table.columns.length) throw Error('找不到该表或视图')
  const columns = table.columns.map((c) => c.name)
  let count = 0
  async function* chunks() {
    if (format === 'sql') {
      const { ddl } = await details(db, name)
      yield ddl.trimEnd().replace(/;$/, '') + ';\n'
      if (db.kind === 'sqlite') {
        const indexes = await db.rows(
          "SELECT sql FROM main.sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name",
          [name],
          true,
        )
        for (const [sql] of indexes.rows) yield String(sql).trimEnd().replace(/;$/, '') + ';\n'
      }
      return
    }
    const csv = format === 'csv'
    yield csv ? csvRows([columns], true) : '[\n'
    let batch: Cell[][] = []
    function flush() {
      const result = csv
        ? csvRows(batch)
        : (count > batch.length ? ',\n' : '') +
          batch
            .map((row) => JSON.stringify(Object.fromEntries(columns.map((k, i) => [k, row[i]]))))
            .join(',\n')
      batch = []
      return result
    }
    const sql = 'SELECT ' + columns.map(quote).join(', ') + ' FROM ' + tableRef(db, name)
    let size = 0
    for await (const row of db.scan(sql)) {
      if (row.length !== columns.length || row.some((v) => typeof v === 'number' && !Number.isFinite(v)))
        throw Error('表结构已变更或包含无法导出的值')
      for (const value of row) size += typeof value === 'string' ? value.length : 8
      batch.push(row)
      count++
      if (batch.length >= 256 || size >= 512 * 1024) {
        yield flush()
        size = 0
      }
    }
    if (batch.length) yield flush()
    if (!csv) yield '\n]\n'
  }
  try {
    await pipeline(chunks(), createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
    await rename(temp, path)
    return count
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}
