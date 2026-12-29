import { createHash } from 'node:crypto'
import type { Cell, SyncPlan } from '../shared/types'
import {
  checkWritable,
  insertSql,
  isGenerated,
  MAX_ROWS,
  quote,
  tableRef,
  type Column,
  type Driver,
  type Table,
} from './sqlDriver'

type Pending = { plan: SyncPlan; expectedDigest?: string; targetDigest?: string; execute(): Promise<void> }

function primary(columns: Column[]) {
  return columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk)
}

// Only generate DDL for definitions we can express explicitly. Never treat SQL
// returned by another server as an executable script on the destination.
function definition(db: Driver, c: Column, inlinePk: boolean) {
  const type = c.type.trim()
  if (
    !/^[a-z0-9_ ]*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?: unsigned)?(?: zerofill)?$/i.test(type) ||
    isGenerated(c)
  ) {
    throw new Error(`请手动创建复杂类型或生成列：${c.name}`)
  }
  const parts = [quote(c.name), type]
  if (c.collation) {
    if (!/^\w+$/.test(c.collation)) throw new Error('无法识别排序规则')
    parts.push('CHARACTER SET', c.collation.split('_')[0], 'COLLATE', c.collation)
  }
  if (c.notNull) parts.push('NOT NULL')
  if (inlinePk) parts.push('PRIMARY KEY')
  if (/auto_increment/i.test(c.extra)) parts.push('AUTO_INCREMENT')
  if (c.defaultValue != null) {
    const value = String(c.defaultValue)
    if (
      /^current_(?:timestamp|date|time)(?:\(\d*\))?$/i.test(value) &&
      (db.kind === 'sqlite' || /default_generated/i.test(c.extra))
    ) {
      parts.push('DEFAULT', value)
    } else if (db.kind === 'mysql' && !/default_generated/i.test(c.extra) && !/[\\\0]/.test(value)) {
      parts.push('DEFAULT', "'" + value.replaceAll("'", "''") + "'")
    } else if (
      db.kind === 'sqlite' &&
      /^(?:'(?:[^']|'')*'|[+-]?\d+(?:\.\d+)?|null|true|false)$/i.test(value)
    ) {
      parts.push('DEFAULT', value)
    } else throw new Error(`请手动处理默认表达式：${c.name}`)
  }
  const update = /on update current_timestamp(?:\(\d*\))?/i.exec(c.extra)
  if (update) parts.push(update[0])
  if (db.kind === 'mysql' && c.comment) {
    if (/[\\\0]/.test(c.comment)) throw Error('请手动处理含特殊字符的字段注释')
    parts.push('COMMENT', "'" + c.comment.replaceAll("'", "''") + "'")
  }
  return parts.filter(Boolean).join(' ')
}

function schemaPlan(db: Driver, source: Table, target: Table | undefined, fingerprint: string): Pending {
  const table = tableRef(db, source.name)
  let sql: string[] = []
  const notes: string[] = []
  let changes = 0
  if (!target) {
    const keys = primary(source.columns)
    const inline = db.kind === 'sqlite' && keys.length === 1
    const lines = source.columns.map((c) => definition(db, c, inline && !!c.pk))
    if (keys.length && !inline) lines.push(`PRIMARY KEY (${keys.map((c) => quote(c.name)).join(', ')})`)
    const engine = db.kind === 'mysql' ? ' ENGINE=InnoDB' : ''
    sql.push(`CREATE TABLE ${table} (\n  ${lines.join(',\n  ')}\n)${engine}`)
    changes = 1
  } else {
    const additions: string[] = []
    for (const col of source.columns) {
      const prior = target.columns.find((t) => t.name === col.name)
      if (prior) {
        if (JSON.stringify(prior) !== JSON.stringify(col)) {
          notes.push(`字段定义不同，保留目标定义：${col.name}（${prior.type}）`)
        }
      } else if (col.pk || (col.notNull && col.defaultValue == null) || /auto_increment/i.test(col.extra)) {
        notes.push(`请手动添加主键、自增或无默认值的必填列：${col.name}`)
      } else {
        additions.push('ADD COLUMN ' + definition(db, col, false))
      }
    }
    const extra = target.columns.filter((t) => !source.columns.some((c) => t.name === c.name))
    if (extra.length) notes.push('保留目标独有字段：' + extra.map((c) => c.name).join('、'))
    changes = additions.length
    if (changes) {
      const clauses = db.kind === 'mysql' ? [additions.join(', ')] : additions
      sql = clauses.map((clause) => `ALTER TABLE ${table} ${clause}`)
    }
  }
  if (changes) notes.push('仅处理基本字段和建表主键，不复制其他索引、外键、检查约束、触发器或表选项。')
  const summary = !target
    ? '新建 1 张表'
    : changes
      ? `新增 ${changes} 个字段`
      : notes.length
        ? '存在差异，需手动处理'
        : '字段定义一致'
  return {
    plan: { summary, changes, fingerprint, details: [...sql.map((s) => s + ';'), ...notes] },
    async execute() {
      for (const statement of sql) await db.execute(statement)
    },
  }
}

function indexRows(rows: Cell[][], keys: number[]) {
  const indexed = new Map<string, Cell[]>()
  for (const row of rows) {
    const id = keys.map((i) => row[i])
    const key = JSON.stringify(id)
    if (id.includes(null) || indexed.has(key)) throw new Error('主键为空或重复，无法安全比对')
    indexed.set(key, row)
  }
  return indexed
}

function digestRows(rows: Map<string, Cell[]>) {
  const hash = createHash('sha256')
  const keys = [...rows.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  hash.update(String(keys.length) + '\n')
  for (const key of keys) {
    hash.update(key)
    hash.update('\0')
    hash.update(JSON.stringify(rows.get(key)))
    hash.update('\n')
  }
  return hash.digest('hex')
}

async function dataPlan(
  src: Driver,
  dst: Driver,
  source: Table,
  target: Table,
  lock: boolean,
  metadata: string,
): Promise<Pending> {
  const table = source.name
  const cols = source.columns
  const keys = primary(cols)
  if (!keys.length) throw new Error('数据同步需要主键')
  if (cols.some(isGenerated) || target.columns.some(isGenerated)) throw new Error('暂不支持同步含生成列的表')
  const compatible =
    cols.length === target.columns.length &&
    cols.every((c) =>
      target.columns.some(
        (t) =>
          t.name === c.name &&
          t.type.toLowerCase() === c.type.toLowerCase() &&
          t.pk === c.pk &&
          t.collation === c.collation,
      ),
    )
  if (!compatible) throw new Error('两表的列名、类型、排序规则或主键不一致，请先同步结构')
  const keyIndexes = keys.map((k) => cols.indexOf(k))
  const names = cols.map((c) => c.name)
  async function read(db: Driver) {
    const suffix = lock && db === dst && db.kind === 'mysql' ? ' FOR UPDATE' : ''
    const sql = `SELECT ${names.map(quote).join(', ')} FROM ${tableRef(db, table)} ORDER BY ${keys.map((k) => quote(k.name)).join(', ')} LIMIT ${MAX_ROWS + 1}${suffix}`
    return (await db.query(sql, true)).rows
  }
  const fromRows = await read(src)
  const toRows = await read(dst)
  const from = indexRows(fromRows, keyIndexes)
  const to = indexRows(toRows, keyIndexes)
  const targetDigest = digestRows(to)
  const expectedMap = new Map([...to, ...from])
  const expectedDigest = digestRows(expectedMap)
  const fingerprint = createHash('sha256')
    .update(metadata)
    .update(JSON.stringify([fromRows, toRows]))
    .digest('hex')
  const inserts: Cell[][] = []
  const updates: Cell[][] = []
  const details: string[] = []
  const values = cols.flatMap((c, i) => (c.pk ? [] : [i]))
  for (const [id, row] of from) {
    const prior = to.get(id)
    const changed = prior ? values.filter((i) => prior[i] !== row[i]) : []
    if (prior && !changed.length) continue
    if (prior) updates.push([...values, ...keyIndexes].map((i) => row[i]))
    else inserts.push(row)
    if (details.length < 50) {
      const label = id.length > 100 ? id.slice(0, 100) + '…' : id
      details.push(prior ? `更新 ${label} · ${changed.map((i) => names[i]).join(', ')}` : `新增 ${label}`)
    }
  }
  const changes = inserts.length + updates.length
  const kept = to.size - (from.size - inserts.length)
  if (changes > 50) details.push(`另有 ${changes - 50} 行变更`)
  const summary = `新增 ${inserts.length} 行 · 更新 ${updates.length} 行 · 保留目标独有 ${kept} 行`
  return {
    plan: { summary, details, changes, fingerprint },
    expectedDigest,
    targetDigest,
    async execute() {
      if (!changes) return
      const set = values.map((i) => quote(names[i]) + ' = ?').join(', ')
      const where = keys.map((k) => quote(k.name) + ' = ?').join(' AND ')
      const update = `UPDATE${dst.kind === 'sqlite' ? ' OR ABORT' : ''} ${tableRef(dst, table)} SET ${set} WHERE ${where}`
      if (inserts.length) await dst.executeBatchInsert(table, names, inserts)
      for (const row of updates) await dst.execute(update, row)
      // Reject lossy conversion, implicit defaults or unexpected trigger effects.
      const actual = indexRows(await read(dst), keyIndexes)
      if (
        actual.size !== expectedMap.size ||
        [...expectedMap].some(([key, row]) => JSON.stringify(actual.get(key)) !== JSON.stringify(row))
      ) {
        throw new Error('写入后校验失败，请检查类型转换、约束或触发器')
      }
    },
  }
}

export async function makePlan(
  src: Driver,
  dst: Driver,
  name: string,
  mode: 'schema' | 'data',
  lock: boolean,
  identities: unknown[],
  catalogs?: { source: Map<string, Table>; target: Map<string, Table> },
): Promise<Pending> {
  const source = catalogs
    ? catalogs.source.get(name)
    : (await src.catalog(undefined, name)).find((t) => t.name === name)
  const target = catalogs
    ? catalogs.target.get(name)
    : (await dst.catalog(undefined, name)).find((t) => t.name === name)
  if (source?.type !== 'table') throw new Error('请选择存在的源表，视图不支持同步')
  if (target) checkWritable(target)
  const metadata = JSON.stringify([identities, src.kind, mode, source, target])
  if (mode === 'schema')
    return schemaPlan(dst, source, target, createHash('sha256').update(metadata).digest('hex'))
  checkWritable(target)
  return dataPlan(src, dst, source, target, lock, metadata)
}

// Only used within syncSql's exclusive sessions and (on apply) destination transaction.
// Keep the previews, not every table's row buffers. Verify all previews before the first write.
export async function syncBatch(
  src: Driver,
  dst: Driver,
  tables: string[],
  mode: 'data' | 'schema',
  identities: string[],
  fingerprint?: string,
): Promise<SyncPlan> {
  if (
    !tables.length ||
    tables.some((t) => typeof t !== 'string' || !t) ||
    new Set(tables).size !== tables.length
  )
    throw Error('请选择至少一张表且不要重复')
  if (mode === 'schema' && dst.kind === 'mysql') throw Error('MySQL 结构变更会隐式提交，请逐表同步结构')
  const apply = fingerprint !== undefined
  const [a, b] = await Promise.all([src.catalog(), dst.catalog()])
  const catalogs = { source: new Map(a.map((t) => [t.name, t])), target: new Map(b.map((t) => [t.name, t])) }
  const previews: SyncPlan[] = []
  const expectedDigests: (string | undefined)[] = []
  async function inspect(table: string, action: (item: Pending) => Promise<void>) {
    try {
      await action(await makePlan(src, dst, table, mode, apply, identities, catalogs))
    } catch (e) {
      throw Error('表「' + table + '」 · ' + (e instanceof Error ? e.message : String(e)), { cause: e })
    }
  }
  for (const table of tables)
    await inspect(table, async (item) => {
      previews.push(item.plan)
      expectedDigests.push(item.expectedDigest)
    })
  const changed = previews.filter((p) => p.changes).length
  const changes = previews.reduce((n, p) => n + p.changes, 0)
  const digest = createHash('sha256')
    .update(JSON.stringify([tables, previews.map((p) => p.fingerprint)]))
    .digest('hex')
  const combined: SyncPlan = {
    fingerprint: digest,
    changes,
    summary:
      tables.length +
      ' 张表 · ' +
      changed +
      ' 张有变更 · ' +
      changes +
      (mode === 'data' ? ' 行写入' : ' 项结构变更'),
    details: previews.flatMap((p, i) => ['【' + tables[i] + '】 ' + p.summary, ...p.details, '']),
  }
  if (!apply) return combined
  if (!fingerprint || digest !== fingerprint) throw Error('同步内容已变化，请重新预览')
  for (const [i, table] of tables.entries()) {
    if (!previews[i].changes) continue
    await inspect(table, async (item) => {
      if (item.plan.fingerprint !== previews[i].fingerprint) throw Error('同步内容已变化，请重新预览')
      await item.execute()
    })
  }
  // A later trigger may have deleted/mutated a target-only row, inserted an unexpected row,
  // or changed a row in an earlier or zero-change table within the same transaction.
  if (mode === 'data' && changes) {
    for (const [i, table] of tables.entries()) {
      const expected = expectedDigests[i]
      if (!expected) continue
      await inspect(table, async (item) => {
        if (item.targetDigest !== expected) {
          throw Error('批量写入后目标结果与预期存在差异，请检查数据变更或关联触发器')
        }
      })
    }
  }
  return combined
}
