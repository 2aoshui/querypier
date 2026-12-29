import { createHash } from 'node:crypto'
import type { Browse, TablePage, WriteRow, Cell, Field } from '../shared/types'
import { quote, insertSql, tableRef, isGenerated, type Driver, type Table } from './sqlDriver'

function editable(table: Table) {
  if (table.type !== 'table') return '视图只支持浏览'
  if (!['InnoDB', 'SQLite'].includes(table.engine)) return '只支持编辑 InnoDB 或 SQLite 表'
  if (!table.columns.some((c) => c.pk)) return '表中没有主键，已启用只读模式'
  if (
    table.columns.some((c) =>
      /\b(?:blob|tinyblob|mediumblob|longblob|binary|varbinary|bit|geometry|point|polygon|linestring)\b/i.test(
        c.type,
      ),
    )
  )
    return '包含二进制字段，已启用只读模式'
}

async function describe(db: Driver, name: string, useCache = false) {
  const table = (await db.catalog(undefined, name, useCache)).find((t) => t.name === name)
  if (!table || !table.columns.length) throw Error('找不到这张表，请刷新对象列表')
  const keys = table.columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk)
  const fields: Field[] = table.columns.map((c) => ({
    name: c.name,
    type: c.type,
    pk: c.pk,
    notNull: c.notNull,
    defaultValue: c.defaultValue,
    comment: c.comment,
    extra: c.extra,
    generated: isGenerated(c),
    auto:
      /auto_increment/i.test(c.extra) ||
      (db.kind === 'sqlite' && keys.length === 1 && !!c.pk && /^integer$/i.test(c.type)),
  }))
  const revision = createHash('sha256')
    .update(JSON.stringify([await db.identity(!useCache), table]))
    .digest('hex')
  const columns = fields.map((f) => f.name)
  const ref = tableRef(db, name)
  const select = 'SELECT ' + columns.map(quote).join(', ') + ' FROM ' + ref
  return { fields, keys, columns, ref, select, revision, readonly: editable(table) }
}

export async function browseTable(db: Driver, opts: Browse, allowCache = !opts.refresh): Promise<TablePage> {
  const { table, offset, limit, sort, desc, search, field, schemaOnly } = opts
  let meta = await describe(db, table, allowCache)
  const hasUnknownColumn = () =>
    (sort && !meta.columns.includes(sort)) ||
    (field && !meta.columns.includes(field)) ||
    !!opts.rules?.some((r) => !meta.columns.includes(r.field))
  if (allowCache && hasUnknownColumn()) {
    db.invalidateMetadata(db.kind === 'mysql' ? db.selected || undefined : undefined, table)
    meta = await describe(db, table, false)
  }
  const { fields, columns, keys, select, revision, readonly } = meta
  if (schemaOnly) return { columns, rows: [], fields, more: false, revision, readonly }
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500)
    throw Error('无效的分页参数')
  if ((sort && !columns.includes(sort)) || (field && !columns.includes(field)))
    throw Error('字段已变化，请刷新表格')
  let sql = select
  const params: Cell[] = []
  const where: string[] = []
  if (search) {
    if (search.length > 512) throw Error('筛选值最多 512 个字符')
    const pattern = '%' + search.replace(/[!%_]/g, (c) => '!' + c) + '%'
    const cast = db.kind === 'mysql' ? 'CHAR' : 'TEXT'
    const tests = (field ? [field] : columns).map((c) => {
      params.push(pattern)
      return 'CAST(' + quote(c) + ' AS ' + cast + ") LIKE ? ESCAPE '!'"
    })
    where.push('(' + tests.join(' OR ') + ')')
  }
  if (opts.rules?.length) {
    if (!Array.isArray(opts.rules) || opts.rules.length > 32) throw Error('最多使用 32 条筛选条件')
    const terms = opts.rules.map((rule) => {
      if (!columns.includes(rule.field)) throw Error('筛选字段不存在，请刷新表格')
      const col = quote(rule.field)
      const op = rule.op
      if (op === 'null' || op === 'notnull') return col + (op === 'null' ? ' IS NULL' : ' IS NOT NULL')
      if (typeof rule.value !== 'string' || rule.value.length > 512) throw Error('请填写有效的筛选值')
      if (op === 'between') {
        if (typeof rule.end !== 'string' || !rule.end || rule.end.length > 512 || !rule.value)
          throw Error('请填写区间两端的值')
        params.push(rule.value, rule.end)
        return col + ' BETWEEN ? AND ?'
      }
      if (['contains', 'excludes', 'starts', 'ends'].includes(op)) {
        const val = rule.value.replace(/[!%_]/g, (c) => '!' + c)
        params.push((op === 'starts' ? '' : '%') + val + (op === 'ends' ? '' : '%'))
        return (
          'CAST(' +
          col +
          ' AS ' +
          (db.kind === 'mysql' ? 'CHAR' : 'TEXT') +
          ')' +
          (op === 'excludes' ? ' NOT' : '') +
          " LIKE ? ESCAPE '!'"
        )
      }
      const operators = new Map([
        ['eq', '='],
        ['ne', '<>'],
        ['gt', '>'],
        ['gte', '>='],
        ['lt', '<'],
        ['lte', '<='],
      ])
      const cmp = operators.get(op)
      if (!cmp) throw Error('无效的筛选运算符')
      params.push(rule.value)
      return col + ' ' + cmp + ' ?'
    })
    where.push('(' + terms.join(opts.combine === 'any' ? ' OR ' : ' AND ') + ')')
  }
  if (where.length) sql += ' WHERE ' + where.join(' AND ')
  const order = [...(sort ? [sort] : []), ...keys.map((k) => k.name).filter((name) => name !== sort)]
  if (order.length)
    sql += ' ORDER BY ' + order.map((name) => quote(name) + (desc ? ' DESC' : ' ASC')).join(', ')
  // Only validated integers are embedded. Fetch one extra row to avoid COUNT(*) on large tables.
  try {
    const grid = await db.rows(sql + ' LIMIT ' + (limit + 1) + ' OFFSET ' + offset, params)
    if (grid.truncated && !grid.rows.length) throw Error('单行数据超过 16 MiB，请改用 SQL 选择部分字段')
    const more = grid.rows.length > limit || !!grid.truncated
    return {
      columns,
      columnTypes: grid.columnTypes,
      rows: grid.rows.slice(0, limit),
      fields,
      more,
      revision,
      readonly,
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (allowCache && (code === 'ER_BAD_FIELD_ERROR' || code === 'ER_NO_SUCH_TABLE')) {
      db.invalidateMetadata(db.kind === 'mysql' ? db.selected || undefined : undefined, table)
      return browseTable(db, opts, false)
    }
    throw error
  }
}

function checkValue(field: Field, value: Cell, kind: Driver['kind']) {
  if (value === null) {
    if (field.notNull || field.pk) throw Error(field.name + ' 不能为空')
    return
  }
  if (typeof value !== 'string' && !Number.isFinite(value)) throw Error('字段值无效')
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value))
    throw Error('大整数请使用精确文本输入')
  if (/^(?:tinyint|smallint|mediumint|int|bigint|integer)\b/i.test(field.type)) {
    if (!/^[-+]?\d+$/.test(String(value))) throw Error(field.name + ' 需要整数')
    if (kind === 'sqlite') {
      // SQLite otherwise stores an overflowing integer literal as an approximate REAL.
      const canonical = String(value).replace(/^([+-]?)0+(?=\d)/, '$1')
      if (
        canonical.length > 20 ||
        BigInt(canonical) < -9223372036854775808n ||
        BigInt(canonical) > 9223372036854775807n
      )
        throw Error(field.name + ' 超出 SQLite 64 位整数范围')
    }
  }
  if (
    /^(?:decimal|numeric|float|double|real)\b/i.test(field.type) &&
    (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value)) || !Number.isFinite(Number(value)))
  )
    throw Error(field.name + ' 需要有效数字')
}

// The caller owns the transaction. Re-read and lock the original row before writing.
export async function writeTableRow(db: Driver, change: WriteRow) {
  const { columns, fields, keys, ref, select, revision, readonly } = await describe(db, change.table)
  if (readonly) throw Error(readonly)
  if (revision !== change.revision) throw Error('当前数据库或表结构已变更，请重新加载表格')
  const changed = change.op === 'delete' ? [] : Object.entries(change.fields)
  for (const [name, value] of changed) {
    const field = fields.find((f) => f.name === name)
    if (!field || field.generated || (change.op === 'update' && field.pk)) throw Error('不能修改字段 ' + name)
    checkValue(field, value, db.kind)
  }
  if (change.op === 'insert') {
    if (!changed.length) throw Error('请至少填写一个字段')
    for (const f of fields) {
      if (
        !f.auto &&
        !f.generated &&
        (f.notNull || f.pk) &&
        f.defaultValue == null &&
        !Object.hasOwn(change.fields, f.name)
      )
        throw Error('请填写 ' + f.name)
    }
    await db.execute(
      insertSql(
        db,
        change.table,
        changed.map(([name]) => name),
      ),
      changed.map(([, value]) => value),
    )
    return
  }
  if (change.op !== 'update' && change.op !== 'delete') throw Error('无效的操作')
  const { original } = change
  if (original.length !== columns.length) throw Error('记录与字段不匹配')
  const values = keys.map((k) => original[columns.indexOf(k.name)])
  if (values.some((v) => v == null)) throw Error('主键为空，无法定位记录')
  const where = ' WHERE ' + keys.map((k) => quote(k.name) + ' = ?').join(' AND ')
  const check = await db.rows(
    select + where + ' LIMIT 2' + (db.kind === 'mysql' ? ' FOR UPDATE' : ''),
    values,
    true,
  )
  if (check.rows.length !== 1 || check.rows[0].some((value, i) => value !== original[i])) {
    throw Error('记录已修改或删除，请刷新后重新核对。本次未写入。')
  }
  if (change.op === 'delete') {
    await db.execute('DELETE FROM ' + ref + where, values)
    return
  }
  if (!changed.length) throw Error('没有可提交的更改')
  const assignments = changed.map(([key]) => quote(key) + ' = ?').join(', ')
  const update = db.kind === 'sqlite' ? 'UPDATE OR ABORT ' : 'UPDATE '
  await db.execute(update + ref + ' SET ' + assignments + where, [
    ...changed.map(([, value]) => value),
    ...values,
  ])
}
