import type { Cell, Grid } from '../shared/types'

export const MAX_OBJECTS = 500
export const MAX_ROWS = 1000

export function cell(value: unknown): Cell {
  if (value == null) return null
  if (typeof value === 'number' || typeof value === 'string') return value
  return JSON.stringify(value)
}

// Bound large, sparse JSON documents before allocating a grid with mostly empty cells.
export function recordGrid(records: Record<string, unknown>[]): Grid {
  const page = records.slice(0, MAX_ROWS)
  const columns = new Set<string>()
  for (const item of page) {
    for (const key of Object.keys(item)) {
      columns.add(key)
      if (columns.size > 128) break
    }
    if (columns.size > 128) break
  }
  const truncated = page.length < records.length
  if (columns.size > 128 || columns.size === 0) {
    return { columns: ['JSON'], rows: page.map((item) => [cell(item)]), truncated }
  }
  const names = [...columns]
  return {
    columns: names,
    rows: page.map((item) => names.map((key) => (Object.hasOwn(item, key) ? cell(item[key]) : null))),
    truncated,
  }
}
