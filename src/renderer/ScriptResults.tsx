import { useState } from 'react'
import { ArrowLeft, Clock3, ListChecks } from 'lucide-react'
import type { SqlStatement } from '../shared/sql-script'
import type { StatementResult } from '../shared/types'
import type { Notify } from './model'
import { Result } from './Result'

export interface ScriptRun {
  statements: SqlStatement[]
  results: StatementResult[]
}

export function ScriptResults({
  run: { statements, results },
  ms,
  initialSize,
  notify,
  locate,
}: {
  run: ScriptRun
  ms: number
  initialSize?: number
  notify: Notify
  locate: (line: number) => void
}) {
  const [index, select] = useState(-1)
  const failed = results.findIndex((r) => r.error !== undefined)
  const skipped = statements.length - results.length
  const relativeLine = Number(results[failed]?.error?.match(/\bat line (\d+)\s*$/i)?.[1])
  const errorLine =
    failed < 0
      ? 0
      : statements[failed].line +
        (relativeLine > 0 && relativeLine <= statements[failed].sql.split('\n').length ? relativeLine - 1 : 0)
  const affected = results.reduce((sum, r) => sum + (r.grid?.affected ?? 0), 0)
  if (index >= 0) {
    return (
      <Result
        initialSize={initialSize}
        result={results[index].grid}
        busy={false}
        ms={results[index].ms}
        error=""
        notify={notify}
        back={
          <button className="script-link" onClick={() => select(-1)}>
            <ArrowLeft size={14} />
            执行摘要
          </button>
        }
      />
    )
  }
  return (
    <section className="result script-results">
      <div className="result-bar">
        <span className="result-title">
          <ListChecks />
          执行摘要
        </span>
        <span className={failed >= 0 ? 'error' : 'success'}>
          成功 {failed >= 0 ? failed : results.length} / {statements.length} 条
        </span>
        <span>影响 {affected} 行</span>
        <div className="grow" />
        <span className="elapsed">
          <Clock3 />
          {ms} ms
        </span>
      </div>
      {failed >= 0 && (
        <div className="script-error error" role="alert">
          <button onClick={() => locate(errorLine)}>
            第 {failed + 1} 条 · 第 {errorLine} 行
          </button>
          <span>
            {results[failed].error}
            {skipped > 0 && `。后续 ${skipped} 条未执行。`}
          </span>
        </div>
      )}
      <div className="grid-scroll">
        <table>
          <thead>
            <tr>
              <th className="ordinal">#</th>
              <th>起始行</th>
              <th>SQL</th>
              <th>执行结果</th>
              <th>耗时</th>
            </tr>
          </thead>
          <tbody>
            {results.map(({ ms, grid, error, omittedRows, cancelled }, i) => (
              <tr key={i}>
                <td className="ordinal">{i + 1}</td>
                <td>
                  <button
                    className="script-link"
                    title="定位到编辑器"
                    onClick={() => locate(statements[i].line)}
                  >
                    {statements[i].line}
                  </button>
                </td>
                <td title={statements[i].sql}>{statements[i].sql}</td>
                <td>
                  {error !== undefined ? (
                    <span className="error">{cancelled ? '已停止' : '执行失败'}</span>
                  ) : omittedRows !== undefined ? (
                    <span title="脚本结果合计超过 16 MiB，可单独运行此查询查看">已省略结果集</span>
                  ) : grid?.columns.length ? (
                    <button className="script-link" onClick={() => select(i)}>
                      查看 {grid.rows.length} 行{grid.truncated && '（已截断）'}
                    </button>
                  ) : (
                    <span className="success">
                      {grid?.affected || /^(INSERT|REPLACE|UPDATE|DELETE)\b/i.test(statements[i].sql)
                        ? '影响 ' + (grid?.affected ?? 0) + ' 行'
                        : '成功'}
                    </span>
                  )}
                </td>
                <td>{ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
