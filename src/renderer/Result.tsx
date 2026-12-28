import { useMemo, useState } from 'react'
import {
  Table2,
  Search,
  Download,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  AlertCircle,
  Clock3,
  Copy,
  FileJson,
  FileSpreadsheet,
  LoaderCircle,
} from 'lucide-react'
import type { Cell, Grid } from '../shared/types'
import { message, type Notify } from './model'

const states = new Map([
  ['已完成', 'ok'],
  ['已退款', 'refund'],
  ['待付款', 'pending'],
  ['配送中', 'going'],
])
export function CellDisplay({ value, name }: { value: Cell; name: string }) {
  if (value === null) return <em>NULL</em>
  const tone = name === 'status' ? states.get(String(value)) : undefined
  if (tone) return <span className={'badge ' + tone}>{value}</span>
  if (typeof value === 'number' && name === 'amount' && Number(value.toFixed(2)) === value)
    return value.toFixed(2)
  return String(value)
}
export function ExportMenu({ grid, notify, label = '导出' }: { grid: Grid; notify: Notify; label?: string }) {
  const [menu, setMenu] = useState(false)
  async function download(format: 'csv' | 'json') {
    setMenu(false)
    try {
      const path = await window.pier.exportRows({ rows: grid.rows, columns: grid.columns }, format)
      if (path) notify('已导出 ' + grid.rows.length + ' 行至 ' + path)
    } catch (e) {
      notify(message(e), true)
    }
  }
  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false)
      }}
    >
      <button disabled={!grid.rows.length} onClick={() => setMenu(!menu)}>
        <Download />
        {label}
        <ChevronDown size={13} />
      </button>
      {menu && (
        <div className="popup right">
          <button onClick={() => download('csv')}>
            <FileSpreadsheet />
            导出 CSV
          </button>
          <button onClick={() => download('json')}>
            <FileJson />
            导出 JSON
          </button>
        </div>
      )}
    </div>
  )
}

export function Result({
  initialSize = 50,
  result,
  busy,
  error,
  ms,
  notify,
}: {
  initialSize?: number
  result?: Grid
  busy: boolean
  error: string
  ms: number
  notify: Notify
}) {
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ index: number; up: boolean }>()
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(initialSize)
  const matches = useMemo(() => {
    let rows = result?.rows || []
    if (search)
      rows = rows.filter((row) =>
        row.some((cell) => String(cell).toLowerCase().includes(search.toLowerCase())),
      )
    if (sort) {
      const { index, up } = sort
      rows = [...rows].sort((a, b) => {
        const l = a[index],
          r = b[index]
        return (
          (up ? 1 : -1) *
          (typeof l === 'number' && typeof r === 'number'
            ? l - r
            : String(l).localeCompare(String(r), 'zh-CN', { numeric: true }))
        )
      })
    }
    return rows
  }, [result, search, sort])
  const grid = !!result?.columns.length
  const start = page * size
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制到剪贴板')
    } catch (e) {
      notify(message(e), true)
    }
  }
  return (
    <section className="result">
      <div className="result-bar">
        <span className="result-title">
          <Table2 />
          查询结果 {grid && <strong>{matches.length}</strong>}
        </span>
        {result && !busy && (
          <span className="elapsed">
            <Clock3 />
            {ms} ms
          </span>
        )}
        <div className="grow" />
        {grid && (
          <>
            <label className="search filter">
              <Search />
              <input
                placeholder="筛选结果"
                aria-label="筛选结果"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(0)
                }}
              />
            </label>
            <button
              className="icon"
              title="复制结果（含列名）"
              onClick={() => copy([result.columns, ...matches].map((r) => r.join('\t')).join('\n'))}
            >
              <Copy />
            </button>
            <ExportMenu grid={{ ...result, rows: matches }} notify={notify} />
          </>
        )}
      </div>
      {busy ? (
        <div className="empty">
          <LoaderCircle className="spin" />
          正在执行查询…
        </div>
      ) : error ? (
        <div className="empty error">
          <AlertCircle />
          {error}
        </div>
      ) : !grid ? (
        <div className="empty">
          {result ? (
            <>
              <CheckCircle2 />
              执行成功，影响 {result.affected ?? 0} 行
            </>
          ) : (
            '按 Ctrl + Enter 运行查询'
          )}
        </div>
      ) : (
        <>
          <div className="grid-scroll">
            <table>
              <thead>
                <tr>
                  <th className="ordinal">#</th>
                  {result.columns.map((col, i) => (
                    <th
                      key={i}
                      onClick={() => {
                        setSort({ index: i, up: sort?.index === i ? !sort.up : true })
                        setPage(0)
                      }}
                    >
                      <span>
                        {col}
                        {sort?.index === i && (sort.up ? <ArrowUp /> : <ArrowDown />)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matches.slice(start, start + size).map((row, i) => (
                  <tr key={i}>
                    <td className="ordinal">{start + i + 1}</td>
                    {row.map((cell, j) => {
                      const str = String(cell)
                      return (
                        <td key={j} title={str} onDoubleClick={() => copy(cell == null ? '' : str)}>
                          <CellDisplay value={cell} name={result.columns[j]} />
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!matches.length && <div className="empty">没有匹配的记录</div>}
          </div>
          <div className="pagination">
            {result.truncated && <span className="warning">结果已截断，导出仅包含当前结果</span>}
            <span>
              {matches.length ? start + 1 : 0} – {Math.min(start + size, matches.length)} / {matches.length}{' '}
              行
            </span>
            <div className="grow" />
            <select
              aria-label="每页行数"
              value={size}
              onChange={(e) => {
                setPage(0)
                setSize(Number(e.target.value))
              }}
            >
              {[20, 50, 100, 200, 500].map((n) => (
                <option value={n} key={n}>
                  {n} 行 / 页
                </option>
              ))}
            </select>
            <button className="icon" title="上一页" disabled={!page} onClick={() => setPage(page - 1)}>
              <ChevronLeft />
            </button>
            <span>
              {page + 1} / {Math.max(1, Math.ceil(matches.length / size))}
            </span>
            <button
              className="icon"
              title="下一页"
              disabled={start + size >= matches.length}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight />
            </button>
          </div>
        </>
      )}
    </section>
  )
}
