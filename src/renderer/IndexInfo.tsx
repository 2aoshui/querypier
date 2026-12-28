import { useEffect, useMemo, useState } from 'react'
import { Search, RefreshCw, LoaderCircle } from 'lucide-react'
import { message } from './model'
import { Modal } from './Dialogs'
import type { Profile, DbObject } from '../shared/types'

interface Attribute {
  type?: string
  analyzer?: string
  index?: boolean
  properties?: Record<string, Attribute>
  fields?: Record<string, Attribute>
}
interface Index {
  mappings?: { properties?: Record<string, Attribute> }
  settings?: unknown
  aliases?: Record<string, unknown>
}
function paths(root: Record<string, Attribute> = {}, prefix = ''): [string, Attribute][] {
  return Object.entries(root).flatMap(([key, attr]): [string, Attribute][] => {
    const path = prefix + key
    return [[path, attr], ...paths(attr.properties, path + '.'), ...paths(attr.fields, path + '.')]
  })
}
export function IndexInfo({
  profile,
  objects,
  initial,
  close,
}: {
  profile: Profile
  objects: DbObject[]
  initial?: string
  close: () => void
}) {
  const [index, choose] = useState(initial || objects[0]?.name || '')
  const [loading, wait] = useState(false)
  const [err, report] = useState('')
  const [n, reload] = useState(0)
  const [info, set] = useState<Index>()
  const [filter, search] = useState('')
  const [view, select] = useState('字段')
  useEffect(() => {
    if (!index) return
    let alive = true
    wait(true)
    report('')
    set(undefined)
    window.pier
      .query(profile.id, 'GET /' + encodeURIComponent(index))
      .then((grid) => {
        if (!alive) return
        const raw = grid.rows[0]?.[grid.columns.indexOf(index)]
        if (typeof raw !== 'string') throw Error('索引不存在或返回结构不符合预期')
        const meta = JSON.parse(raw)
        if (!meta || typeof meta !== 'object') throw Error('无法读取索引定义')
        set(meta)
      })
      .catch((e) => {
        if (alive) report(message(e))
      })
      .finally(() => {
        if (alive) wait(false)
      })
    return () => {
      alive = false
    }
  }, [index, n, profile.id])
  const items = useMemo(
    () =>
      paths(info?.mappings?.properties).filter(([path]) => path.toLowerCase().includes(filter.toLowerCase())),
    [info, filter],
  )
  return (
    <Modal title="索引详情" close={close} wide>
      <div className="index-info">
        <div className="index-choose">
          <select
            aria-label="索引"
            value={index}
            onChange={(e) => {
              choose(e.target.value)
              search('')
            }}
          >
            {objects.map((o) => (
              <option key={o.name}>{o.name}</option>
            ))}
          </select>
          <button onClick={() => reload(n + 1)} disabled={loading}>
            <RefreshCw />
            刷新
          </button>
        </div>
        <div className="segments">
          {['字段', 'Mapping', '设置', '别名'].map((v) => (
            <button key={v} className={view === v ? 'chosen' : ''} onClick={() => select(v)}>
              {v}
            </button>
          ))}
        </div>
        {loading ? (
          <div className="empty">
            <LoaderCircle className="spin" />
            读取索引…
          </div>
        ) : err ? (
          <div className="error">{err}</div>
        ) : !info ? (
          <p>请刷新连接并选择索引。</p>
        ) : view === '字段' ? (
          <>
            <label className="search">
              <Search />
              <input placeholder="筛选字段路径" value={filter} onChange={(e) => search(e.target.value)} />
            </label>
            <div className="grid-scroll">
              <table>
                <thead>
                  <tr>
                    <th>字段路径</th>
                    <th>类型</th>
                    <th>分析器</th>
                    <th>索引</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(([path, attr]) => (
                    <tr key={path}>
                      <td>{path}</td>
                      <td>{attr.type || 'object'}</td>
                      <td>{attr.analyzer || '—'}</td>
                      <td>{attr.index === undefined ? '默认' : attr.index ? '是' : '否'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!items.length && <div className="empty">没有匹配字段</div>}
            </div>
          </>
        ) : (
          <pre>
            {JSON.stringify(
              (view === 'Mapping' ? info.mappings : view === '设置' ? info.settings : info.aliases) ?? {},
              null,
              2,
            )}
          </pre>
        )}
      </div>
    </Modal>
  )
}
