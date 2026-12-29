import type { Cell, ColumnKind } from './types'

export const textCollator = new Intl.Collator('zh-CN', { numeric: true })

export function isNumericSqlType(decl?: string | null): boolean {
  if (!decl) return false
  return /\b(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|dec|numeric|fixed|float|double|real|year|money)\b/i.test(
    decl,
  )
}

interface ParsedDecimal {
  negative: boolean
  intPart: string
  fracPart: string
}

function parseDecimal(raw: string): ParsedDecimal | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  // Handle simple decimal or integer strings without losing precision.
  const match = /^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(trimmed)
  if (!match) return undefined
  const negative = match[1] === '-'
  let digits = match[2] + (match[3] ?? '')
  let decimalPos = match[2].length
  if (match[4]) {
    const exp = Number(match[4])
    if (!Number.isSafeInteger(exp) || Math.abs(exp) > 10000) return undefined
    decimalPos += exp
  }
  let intPart: string
  let fracPart: string
  if (decimalPos <= 0) {
    intPart = '0'
    fracPart = '0'.repeat(-decimalPos) + digits
  } else if (decimalPos >= digits.length) {
    intPart = digits + '0'.repeat(decimalPos - digits.length)
    fracPart = ''
  } else {
    intPart = digits.slice(0, decimalPos)
    fracPart = digits.slice(decimalPos)
  }
  intPart = intPart.replace(/^0+(?=\d)/, '') || '0'
  fracPart = fracPart.replace(/0+$/, '')
  const isZero = intPart === '0' && fracPart === ''
  return { negative: isZero ? false : negative, intPart, fracPart }
}

export function compareExactNumbers(a: string | number, b: string | number): number | undefined {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) || Number.isNaN(b)) return undefined
    return a < b ? -1 : a > b ? 1 : 0
  }
  const left = parseDecimal(String(a))
  const right = parseDecimal(String(b))
  if (!left || !right) return undefined
  if (left.negative !== right.negative) return left.negative ? -1 : 1
  const sign = left.negative ? -1 : 1
  if (left.intPart.length !== right.intPart.length) {
    return sign * (left.intPart.length < right.intPart.length ? -1 : 1)
  }
  if (left.intPart !== right.intPart) {
    return sign * (left.intPart < right.intPart ? -1 : 1)
  }
  const maxFrac = Math.max(left.fracPart.length, right.fracPart.length)
  for (let i = 0; i < maxFrac; i++) {
    const lc = left.fracPart.charCodeAt(i) || 48 // '0'
    const rc = right.fracPart.charCodeAt(i) || 48
    if (lc !== rc) return sign * (lc < rc ? -1 : 1)
  }
  return 0
}

export function compareCells(l: Cell | undefined, r: Cell | undefined, kind?: ColumnKind): number {
  if (l === r) return 0
  if (l == null) return 1
  if (r == null) return -1
  if (kind === 'number') {
    const exact = compareExactNumbers(l, r)
    if (exact !== undefined) return exact
  }
  if (typeof l === 'number' && typeof r === 'number') return l - r
  return textCollator.compare(String(l), String(r))
}
