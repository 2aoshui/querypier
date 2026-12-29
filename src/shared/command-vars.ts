export interface CommandVarContext {
  now?: Date
  host?: string
  user?: string
  port?: number
  session?: string
  cwd?: string
}

export interface CommandVarPreset {
  label: string
  token: string
  description: string
}

export const commandVarPresets: readonly CommandVarPreset[] = [
  { label: '日期 (YYYYMMDD)', token: '{{#YYYYMMDD#}}', description: '当天日期，如 20261229' },
  { label: '日期 (YYYY-MM-DD)', token: '{{#YYYY-MM-DD#}}', description: '带横杠日期，如 2026-12-29' },
  { label: '时间戳记', token: '{{#YYYYMMDD_HHmmss#}}', description: '日期与时间，如 20261229_153000' },
  { label: '时间 (HH:mm:ss)', token: '{{#HH:mm:ss#}}', description: '当前时间，如 15:30:00' },
  { label: '昨天', token: '{{#YYYYMMDD -1d#}}', description: '前一天日期，支持 ±Nd / ±Nh / ±Nm 偏移' },
  { label: 'Unix 秒', token: '{{#TIMESTAMP#}}', description: '当前 10 位秒级时间戳' },
  { label: '主机', token: '{{#HOST#}}', description: '当前 SSH 主机地址' },
  { label: '用户', token: '{{#USER#}}', description: '当前 SSH 登录用户名' },
  { label: '当前目录', token: '{{#CWD#}}', description: '当前终端所在路径' },
]

const VAR_PATTERN = /\{\{#([^{}#]+)#\}\}/g
const OFFSET_PATTERN = /^(.*?)\s+([+-]\d+)([dhm])$/
const DATE_TOKEN_PATTERN = /YYYY|yyyy|YY|yy|MM|DD|dd|HH|mm|SSS|ss/g
const SAFE_DATE_CHARS = /^[YMDHmsSyd0-9\-_/:. T]+$/

function pad(n: number, width = 2) {
  return String(n).padStart(width, '0')
}

function applyOffset(base: Date, amount: number, unit: string): Date {
  const ms =
    unit === 'd'
      ? amount * 86_400_000
      : unit === 'h'
        ? amount * 3_600_000
        : amount * 60_000
  return new Date(base.getTime() + ms)
}

function formatDateExpr(expr: string, base: Date): string | undefined {
  let pattern = expr.trim()
  let target = base
  const offset = OFFSET_PATTERN.exec(pattern)
  if (offset) {
    pattern = offset[1].trim()
    target = applyOffset(base, Number(offset[2]), offset[3])
  }
  if (!pattern || !SAFE_DATE_CHARS.test(pattern)) return undefined
  let matched = false
  const stripped = pattern.replace(DATE_TOKEN_PATTERN, () => {
    matched = true
    return ''
  })
  // Reject expressions that still have unrecognized letters after substituting valid date tokens.
  if (!matched || /[A-Za-z]/.test(stripped.replace(/T/g, ''))) return undefined

  const year = target.getFullYear()
  const month = target.getMonth() + 1
  const day = target.getDate()
  const hour = target.getHours()
  const minute = target.getMinutes()
  const second = target.getSeconds()
  const ms = target.getMilliseconds()

  return pattern.replace(DATE_TOKEN_PATTERN, (tok) => {
    switch (tok) {
      case 'YYYY':
      case 'yyyy':
        return String(year)
      case 'YY':
      case 'yy':
        return String(year).slice(-2)
      case 'MM':
        return pad(month)
      case 'DD':
      case 'dd':
        return pad(day)
      case 'HH':
        return pad(hour)
      case 'mm':
        return pad(minute)
      case 'ss':
        return pad(second)
      case 'SSS':
        return pad(ms, 3)
      default:
        return tok
    }
  })
}

export function hasCommandVariables(template: string): boolean {
  VAR_PATTERN.lastIndex = 0
  return VAR_PATTERN.test(template)
}

export function expandCommandVariables(template: string, context: CommandVarContext = {}): string {
  if (!template.includes('{{#')) return template
  const now = context.now ?? new Date()
  return template.replace(VAR_PATTERN, (raw, inner: string) => {
    const expr = inner.trim()
    if (!expr) return raw
    switch (expr.toUpperCase()) {
      case 'TIMESTAMP':
        return String(Math.floor(now.getTime() / 1000))
      case 'TIMESTAMP_MS':
        return String(now.getTime())
      case 'HOST':
        return context.host ?? raw
      case 'USER':
        return context.user ?? raw
      case 'PORT':
        return context.port != null ? String(context.port) : raw
      case 'SESSION':
        return context.session ?? raw
      case 'CWD':
        return context.cwd || raw
      default: {
        const formatted = formatDateExpr(expr, now)
        return formatted !== undefined ? formatted : raw
      }
    }
  })
}
