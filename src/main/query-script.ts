import { setImmediate } from 'node:timers/promises'
import type { StatementResult } from '../shared/types'
import type { SqlSession } from './sql'

const READ_ONLY_QUERY =
  /^\s*(?:SELECT|WITH\b(?![\s\S]*\b(?:INSERT|UPDATE|DELETE|REPLACE)\b)|SHOW|EXPLAIN|DESCRIBE|DESC|PRAGMA|GET|HEAD|PING|INFO|SCAN|MGET|TYPE|TTL|PTTL|EXISTS|HSCAN|HGET|HGETALL|STRLEN|DBSIZE|SCARD|LRANGE|LLEN|SSCAN|ZRANGE|XRANGE|SMEMBERS|ZCARD|HLEN|XINFO)\b/i

export function mayWrite(query: unknown) {
  const statements = Array.isArray(query) ? query : [query]
  return statements.some((sql) => typeof sql !== 'string' || !READ_ONLY_QUERY.test(sql))
}

// The worker owns the connection for this entire task, including USE, session variables and transactions.
export async function runSqlScript(
  session: Pick<SqlSession, 'query'>,
  statements: string[],
  unbound = false,
  signal?: AbortSignal,
) {
  if (
    !Array.isArray(statements) ||
    !statements.length ||
    statements.some((s) => typeof s !== 'string' || !s.trim() || s.includes('\0'))
  )
    throw Error('请输入有效的 SQL 脚本')
  const results: StatementResult[] = []
  // Bound the total result payload even if the script returns many large grids.
  let remaining = 16 * 1024 * 1024
  for (const sql of statements) {
    if (results.length) await setImmediate()
    if (signal?.aborted) {
      results.push({ ms: 0, cancelled: true, error: '已停止，本条语句未执行' })
      break
    }
    const start = performance.now()
    try {
      const grid = await session.query(sql, unbound, signal)
      const ms = Math.round(performance.now() - start)
      if (grid.database) unbound = false
      const size = grid.columns.length ? Buffer.byteLength(JSON.stringify(grid)) : 0
      if (size > remaining) results.push({ ms, omittedRows: grid.rows.length })
      else {
        remaining -= size
        results.push({ ms, grid })
      }
    } catch (e) {
      const cancelled = signal?.aborted
      results.push({
        ms: Math.round(performance.now() - start),
        cancelled,
        error: cancelled
          ? '已请求停止，本条执行结果未确认，请核对数据后再操作'
          : e instanceof Error
            ? e.message
            : String(e),
      })
      break
    }
  }
  return results
}
