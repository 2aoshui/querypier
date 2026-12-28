import { createHash } from 'node:crypto'
import type { TableChange, DesignChange, DesignPlan } from '../shared/types'
import { checkWritable, quote, tableRef, isGenerated, type Driver } from './sqlDriver'
import { details } from './table-details'

function identifier(name: string) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim() !== name ||
    [...name].length > 64 ||
    /[\u0000-\u001f]/.test(name)
  )
    throw Error('名称需为 1 到 64 个字符，首尾不能有空格')
  return quote(name)
}
// Only literals and a small grammar of types enter generated DDL. Backslashes
// have different semantics under NO_BACKSLASH_ESCAPES, so reject them on MySQL.
function literal(text: string, mysql: boolean) {
  if (typeof text !== 'string' || text.includes('\0') || text.length > 4096 || (mysql && text.includes('\\')))
    throw Error('默认值或注释包含不支持的字符，或长度超限')
  return "'" + text.replaceAll("'", "''") + "'"
}
function dataType(input: string) {
  const type = input.trim().toUpperCase().replace(/\s+/g, ' ')
  if (
    !/^(?:(?:TINYINT|SMALLINT|MEDIUMINT|INTEGER|INT|BIGINT|DOUBLE|FLOAT|REAL|NUMERIC|DECIMAL)(?:\(\d{1,3}(?:, ?\d{1,2})?\))?(?: UNSIGNED)?|(?:VAR)?(?:CHAR|BINARY)\(\d{1,5}\)|(?:TINY|MEDIUM|LONG)?(?:TEXT|BLOB)|DATE|(?:DATETIME|TIME|TIMESTAMP)(?:\([0-6]\))?|YEAR|JSON|BOOLEAN|BOOL)$/.test(
      type,
    )
  )
    throw Error('不支持此类型，请使用常见数据类型，例如 VARCHAR(255)、DECIMAL(12,2) 或 INTEGER')
  return type
}

export async function designTable(
  db: Driver,
  table: string,
  change: DesignChange,
  expected?: string,
): Promise<DesignPlan> {
  const meta = (await db.catalog(undefined, table)).find((t) => t.name === table)
  if (!meta || meta.type !== 'table') throw Error('只能修改普通数据表')
  const info = await details(db, table)
  if (info.error) throw Error(info.error)
  const mysql = db.kind === 'mysql'
  const ref = tableRef(db, table)
  const alter = 'ALTER TABLE ' + ref + ' '
  const statements: string[] = []
  let warning: string | undefined
  const column = meta.columns.find((c) => c.name === change.original)
  const index = info.indexes.find((i) => i.name === change.original)
  switch (change.op) {
    case 'dropColumn':
    case 'editColumn':
    case 'addColumn': {
      const existing = change.op !== 'addColumn'
      if (existing && (!column || column.pk || isGenerated(column) || /auto_increment/i.test(column.extra)))
        throw Error('字段不存在或属于受保护的主键、自增列或生成列')
      if (change.op === 'dropColumn') {
        if (meta.columns.length < 2) throw Error('请至少保留一个字段')
        if (info.indexes.some((i) => i.columns.includes(change.original)))
          throw Error('此字段被索引引用，请先处理相关索引')
        statements.push(alter + 'DROP COLUMN ' + quote(change.original))
        warning = '该字段的所有数据将被永久删除。请确认已有备份。'
        break
      }
      const name = identifier(change.name)
      if (
        meta.columns.some(
          (c) => (!existing || c !== column) && c.name.toLowerCase() === change.name.toLowerCase(),
        )
      )
        throw Error('字段名已存在')
      if (existing && column && !mysql) {
        if (column.name === change.name) throw Error('请修改字段名')
        statements.push(alter + 'RENAME COLUMN ' + quote(column.name) + ' TO ' + name)
        break
      }
      if (existing && column?.extra && !/^DEFAULT_GENERATED$/i.test(column.extra))
        throw Error('该字段有特殊属性，请使用 SQL 修改以保留原有属性')
      if (existing && column?.extra && !/^CURRENT_TIMESTAMP(?:\(\d?\))?$/i.test(String(column.defaultValue)))
        throw Error('该默认值为表达式，请使用 SQL 修改')
      const type = dataType(change.type)
      let def = name + ' ' + type
      if (existing && column?.collation && /(CHAR|TEXT)/.test(type)) {
        if (!/^\w+$/.test(column.collation)) throw Error('排序规则无效')
        def += ' CHARACTER SET ' + column.collation.split('_')[0] + ' COLLATE ' + column.collation
      }
      if (change.notNull) def += ' NOT NULL'
      else if (mysql) def += ' NULL'
      if (change.defaultMode === 'literal') def += ' DEFAULT ' + literal(change.value, mysql)
      else if (change.defaultMode === 'now') {
        if (!mysql || !/^DATETIME|^TIMESTAMP/.test(type))
          throw Error('当前时间默认值仅适用于 MySQL 的 DATETIME 或 TIMESTAMP')
        def += ' DEFAULT CURRENT_TIMESTAMP' + (type.match(/\(\d\)$/)?.[0] ?? '')
      } else if (change.defaultMode !== 'none') throw Error('不支持该默认值')
      if (mysql && change.comment) def += ' COMMENT ' + literal(change.comment, true)
      if (existing && column) {
        statements.push(alter + 'CHANGE COLUMN ' + quote(column.name) + ' ' + def)
        warning = '修改类型、长度或非空约束可能影响已有数据。请先备份并核对字段定义。'
      } else statements.push(alter + 'ADD COLUMN ' + def)
      break
    }
    case 'addIndex':
    case 'dropIndex':
    case 'editIndex': {
      const existing = change.op !== 'addIndex'
      if (existing && (!index || index.locked)) throw Error('索引不存在或包含受保护的约束、表达式或特殊属性')
      const actions: string[] = []
      if (existing && index) {
        if (mysql) actions.push('DROP INDEX ' + quote(index.name))
        else statements.push('DROP INDEX main.' + quote(index.name))
        warning = index.unique
          ? '移除或替换唯一索引可能改变数据唯一性约束。'
          : '移除或替换索引可能影响查询性能。'
      }
      if (change.op !== 'dropIndex') {
        const name = identifier(change.name)
        if (
          /^primary$/i.test(change.name) ||
          info.indexes.some(
            (i) => (!existing || i !== index) && i.name.toLowerCase() === change.name.toLowerCase(),
          )
        )
          throw Error('索引名被保留或已存在')
        const cols = change.columns
        if (
          !Array.isArray(cols) ||
          !cols.length ||
          new Set(cols).size !== cols.length ||
          cols.some((c) => !meta.columns.some((f) => f.name === c))
        )
          throw Error('请选择有效且不重复的索引字段')
        const kind = change.unique ? 'UNIQUE INDEX ' : 'INDEX '
        const spec = ' (' + cols.map(quote).join(', ') + ')'
        if (mysql) actions.push('ADD ' + kind + name + spec)
        else statements.push('CREATE ' + kind + 'main.' + name + ' ON ' + quote(table) + spec)
      }
      if (mysql) statements.push(alter + actions.join(', '))
      break
    }
    default:
      throw Error('无效的结构操作')
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([await db.identity(), table, info, statements]))
    .digest('hex')
  if (expected !== undefined) {
    if (!expected || expected !== fingerprint) throw Error('表结构或操作已改变，请刷新并重新预览')
    for (const sql of statements) await db.execute(sql)
  }
  return { statements, fingerprint, warning }
}

export async function changeTable(db: Driver, change: TableChange, expected?: string): Promise<DesignPlan> {
  const { name } = change
  const mysql = db.kind === 'mysql'
  const existing = (await db.catalog(undefined, name)).find((t) => t.name === name)
  const ref = tableRef(db, name)
  let statement: string, warning: string | undefined, rowCount: string | undefined, ddl: string | undefined
  if (change.op === 'create') {
    identifier(name)
    if (existing) throw Error('此名称已被表或视图占用')
    const cols = change.columns
    if (!Array.isArray(cols) || !cols.length || cols.length > 512) throw Error('请设置 1 到 512 个字段')
    if (new Set(cols.map((c) => c.name.toLowerCase())).size !== cols.length) throw Error('字段名重复')
    const keys = cols.filter((c) => c.primary)
    const fields = cols.map((c) => {
      const type = dataType(c.type)
      if (
        c.auto &&
        (!c.primary ||
          keys.length !== 1 ||
          !(mysql
            ? /^(?:BIGINT|INTEGER|INT|SMALLINT|MEDIUMINT|TINYINT)(?: UNSIGNED)?$/.test(type)
            : type === 'INTEGER'))
      )
        throw Error('自增字段必须是唯一的整型主键，SQLite 请使用 INTEGER')
      return (
        identifier(c.name) +
        ' ' +
        type +
        (c.notNull || c.primary ? ' NOT NULL' : '') +
        (c.auto ? (mysql ? ' AUTO_INCREMENT' : ' PRIMARY KEY AUTOINCREMENT') : '')
      )
    })
    if (keys.length && (mysql || !keys[0].auto))
      fields.push('PRIMARY KEY (' + keys.map((c) => identifier(c.name)).join(', ') + ')')
    statement =
      'CREATE TABLE ' + ref + ' (\n  ' + fields.join(',\n  ') + '\n)' + (mysql ? ' ENGINE=InnoDB' : '')
  } else if (change.op === 'clear') {
    checkWritable(existing)
    ddl = (await details(db, name)).ddl
    if (!mysql && /^CREATE VIRTUAL TABLE/i.test(ddl)) throw Error('不支持清空虚拟表')
    rowCount = String((await db.query('SELECT COUNT(*) FROM ' + ref)).rows[0][0])
    statement = 'DELETE FROM ' + ref
    warning = '将永久删除表中所有记录，保留表、索引和自增设置。删除触发器与外键级联可能影响其他表，请先备份。'
  } else throw Error('未知表操作')
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([await db.identity(), statement, ddl, rowCount]))
    .digest('hex')
  if (expected !== undefined) {
    if (!expected || expected !== fingerprint) throw Error('表结构、行数或操作已变化，请重新预览')
    if (change.op === 'clear') {
      if (
        (await db.clear(statement)) !== rowCount ||
        (await db.query('SELECT 1 FROM ' + ref + ' LIMIT 1')).rows.length
      )
        throw Error('删除结果与预览不符，已中止操作')
    } else await db.execute(statement)
  }
  return { statements: [statement], fingerprint, warning, rowCount }
}
