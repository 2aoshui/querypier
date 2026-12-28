import { parse } from 'csv-parse/sync'
import { stringify } from 'csv-stringify/sync'
import type { Cell, Grid } from '../shared/types'

type Format = 'csv' | 'json'
const MAX_ROWS = 10_000
const NULL_MARK = '\\N'

function checkColumns(names: string[]) {
  if (
    !names.length ||
    names.some((name) => typeof name !== 'string' || !name.trim() || name.includes('\0'))
  ) {
    throw new Error('需要非空的列名，请检查文件表头或查询列名')
  }
  if (new Set(names).size !== names.length) {
    throw new Error('列名重复，请修改文件表头或给查询字段设置不同别名')
  }
}

function checkCount(count: number) {
  if (!count || count > MAX_ROWS) throw new Error('每次请导入 1 到 10000 行数据')
}

function readCsv(text: string): Grid {
  let records: string[][]
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      to: MAX_ROWS + 2, // header, data, and one extra row to detect overflow
      cast: (value, context) =>
        value === NULL_MARK && context.records > 0 && !context.quoting ? null : value,
    })
  } catch (error) {
    const line = error instanceof Error && 'lines' in error ? '第 ' + error.lines + ' 行' : ''
    throw new Error('CSV ' + line + '格式错误，请核对双引号与列数')
  }
  const [columns = [], ...rows] = records
  checkColumns(columns)
  checkCount(rows.length)
  return { columns, rows }
}

function readJson(text: string): Grid {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''), (_key, value, context?: { source?: string }) =>
      Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source ? context.source : value,
    )
  } catch {
    throw new Error('文件不是有效的 JSON')
  }
  if (!Array.isArray(data)) throw new Error('JSON 顶层必须是对象数组')
  checkCount(data.length)
  let columns: string[] = []
  const rows = data.map((record, i): Cell[] => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('JSON 每行必须是一个对象')
    }
    if (!i) {
      columns = Object.keys(record)
      checkColumns(columns)
    } else if (
      Object.keys(record).length !== columns.length ||
      !columns.every((name) => Object.hasOwn(record, name))
    ) {
      throw new Error('JSON 每行的字段名必须一致')
    }
    return columns.map((name) => {
      const value = record[name]
      if (value === null || typeof value === 'string' || Number.isFinite(value)) return value
      if (typeof value === 'boolean') return Number(value)
      throw new Error('JSON 仅支持字符串、有限数字、布尔值和 null，请先展开嵌套字段')
    })
  })
  // JSON.parse silently keeps the last duplicate key. For a flat array the number
  // of property tokens must equal the number of cells, including escaped field names.
  let fields = 0
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token[0].endsWith(':')) fields++
  }
  if (fields !== rows.length * columns.length) throw new Error('JSON 含有重复字段名')
  return { columns, rows }
}

export function parseImport(text: string, format: Format): Grid {
  return format === 'csv' ? readCsv(text) : readJson(text)
}

export function serializeExport({ columns, rows }: Grid, format: Format): string {
  checkColumns(columns)
  for (const row of rows) {
    if (row.length !== columns.length) throw new Error('数据行与表头列数不一致')
    if (row.some((v) => v !== null && typeof v !== 'string' && !Number.isFinite(v))) {
      throw new Error('导出结果包含无法序列化的值')
    }
  }
  if (format === 'json') {
    // Object.fromEntries preserves columns named "__proto__" as plain data.
    return JSON.stringify(
      rows.map((row) => Object.fromEntries(columns.map((key, i) => [key, row[i]]))),
      null,
      2,
    )
  }
  return csvRows([columns, ...rows], true)
}

export function csvRows(rows: Cell[][], bom = false) {
  return stringify(rows, {
    bom,
    record_delimiter: 'windows',
    quoted_empty: true,
    escape_formulas: true,
    cast: {
      null: () => NULL_MARK,
      string: (value) => {
        if (value === NULL_MARK) return { value, quoted: true }
        // Also cover leading whitespace before spreadsheet formulas.
        return /^(?:\n|\s+[=+@＝＋＠－-])/.test(value) ? "'" + value : value
      },
    },
  })
}
