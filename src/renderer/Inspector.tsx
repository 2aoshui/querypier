import { useState, useEffect, useMemo, useRef } from 'react'
import {
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Copy,
  Check,
  Database,
  ArrowUp,
  ArrowDown,
  Monitor,
  KeyRound,
  HardDrive,
  Activity,
  Network,
  Columns3,
  Search,
  ChevronRight,
  Timer,
  Layers,
  Plus,
  Pencil,
  LockKeyhole,
} from 'lucide-react'
import { DesignEditor, indexChange } from './Design'
import type { Usage, DbObject, TableDetails, DesignChange } from '../shared/types'
import { dbTarget, isSql, message, type Notify, type Tab } from './model'
import './inspector.css'

interface Props {
  tab: Tab
  active: boolean
  objects?: DbObject[]
  notify: Notify
  refreshObjects: (id: string, database?: string) => Promise<void>
  readColumns: import('./SchemaCache').ReadColumns
  resize: React.ReactNode
}
export function Inspector(props: Props) {
  const kind = props.tab.profile.kind
  const ssh = kind === 'ssh'
  const setting = ssh ? 'ssh-status' : 'sql-details'
  const [visible, open] = useState(localStorage.getItem(setting) !== 'off')
  const [cycle, refresh] = useState(0)
  const toggle = () => {
    localStorage.setItem(setting, visible ? 'off' : 'on')
    open(!visible)
  }
  if (!(ssh || isSql(props.tab.profile)) || props.tab.detached) return null
  const title = ssh ? '服务器状态' : '表详情'
  if (!visible)
    return (
      <button className="inspector-hidden" title={'展开' + title} onClick={toggle}>
        <PanelRightOpen size={15} />
        <span>{title}</span>
      </button>
    )
  return (
    <section className={'inspector ' + (ssh ? 'server-inspect' : 'table-inspect')} aria-label={title}>
      {props.resize}
      <div className="inspect-title">
        {ssh ? <Activity /> : <Database />}
        <b>{title}</b>
        <div className="grow" />
        <button title={'刷新' + title} onClick={() => refresh((n) => n + 1)}>
          <RefreshCw size={14} />
        </button>
        <button title={'收起' + title} onClick={toggle}>
          <PanelRightClose size={15} />
        </button>
      </div>
      {ssh ? <ServerStatus {...props} cycle={cycle} /> : <TableInfo {...props} cycle={cycle} />}
    </section>
  )
}
export function bytes(n: number) {
  if (!Number.isFinite(n)) return '—'
  const i = n < 1024 ? 0 : Math.min(4, Math.floor(Math.log(n) / Math.log(1024)))
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
function gauge(name: string, percent: number, color: string, note?: string) {
  return (
    <div className="gauge" key={name}>
      <div>
        <span title={name}>{name}</span>
        <b>{percent}%</b>
      </div>
      <div className="progress-track">
        <div style={{ width: percent + '%', background: 'var(--' + color + ')' }} />
      </div>
      {note && <small>{note}</small>}
    </div>
  )
}
function ServerStatus({ tab, active, cycle }: Props & { cycle: number }) {
  const [points, record] = useState<Usage[]>([])
  const [err, report] = useState('')
  const [iface, choose] = useState('')
  const [time, mark] = useState('')
  const { id, user, host, port } = tab.profile
  useEffect(() => {
    if (!active) return
    let live = true,
      timer: number | undefined
    async function read() {
      try {
        const data = await window.pier.monitor(id)
        if (!live) return
        record((old) => [...old.slice(-29), data])
        mark(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
        report('')
        timer = window.setTimeout(read, 5000)
      } catch (e) {
        if (live) report(message(e))
      }
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, active, cycle])
  const v = points.at(-1)
  const net = v?.network?.find((n) => n.name === iface) ?? v?.network?.[0]
  const history = points.map((p) => p.network?.find((i) => i.name === net?.name))
  const peak = Math.max(1, ...history.map((x) => Math.max(x?.tx ?? 0, x?.rx ?? 0)))
  const seconds = v?.uptime
  const swap = v?.swap
  return (
    <div className="inspect-scroll">
      <div className="inspect-host">
        <div>
          <span className="online-dot" />
          <strong>{tab.profile.name}</strong>
        </div>
        <code>
          {user}@{host}:{port}
        </code>
        {seconds && (
          <small>
            <Timer size={12} />
            运行 {Math.floor(seconds / 86400)} 天 {Math.floor(seconds / 3600) % 24} 小时{' '}
            {Math.floor(seconds / 60) % 60} 分钟
          </small>
        )}
      </div>
      {err ? (
        <div className="inspect-error">
          {err}
          <p>点击右上角刷新后重试。</p>
        </div>
      ) : !v ? (
        <p>正在采样…</p>
      ) : (
        <>
          <h4>
            <Monitor />
            服务器资源
          </h4>
          {gauge('CPU', v.cpu, 'blue')}
          {gauge('内存', v.ram, 'green', bytes(v.total - v.available) + ' / ' + bytes(v.total))}
          {swap?.total ? (
            gauge(
              '交换空间',
              Math.round(100 - (100 * swap.free) / swap.total),
              'number',
              bytes(swap.total - swap.free) + ' / ' + bytes(swap.total),
            )
          ) : (
            <p>{swap ? '未启用交换空间' : '交换空间数据不可用'}</p>
          )}
          {v.load ? (
            <div className="load-avg">
              {v.load.map((n, i) => (
                <span key={i}>
                  <b>{n.toFixed(2)}</b>
                  <small>{[1, 5, 15][i]} 分钟负载</small>
                </span>
              ))}
            </div>
          ) : (
            <p>无法读取系统负载</p>
          )}
          <h4>
            <Network />
            网络流量
            {net && (
              <select aria-label="网卡" value={net.name} onChange={(e) => choose(e.target.value)}>
                {v.network?.map((n) => (
                  <option key={n.name}>{n.name}</option>
                ))}
              </select>
            )}
          </h4>
          {net ? (
            <>
              <div className="traffic">
                <span>
                  <ArrowUp size={13} />
                  {bytes(net.tx)}/s
                </span>
                <span>
                  <ArrowDown size={13} />
                  {bytes(net.rx)}/s
                </span>
              </div>
              <svg
                className="net-plot"
                viewBox="0 0 180 56"
                preserveAspectRatio="none"
                role="img"
                aria-label="上传和下载速度"
              >
                {history.map((p, i) => (
                  <g key={i} transform={'translate(' + (30 - history.length + i) * 6 + ',0)'}>
                    <rect
                      width={2}
                      y={56 - (55 * (p?.tx ?? 0)) / peak}
                      height={(55 * (p?.tx ?? 0)) / peak}
                      fill="var(--blue)"
                    />
                    <rect
                      x={2.5}
                      width={2}
                      y={56 - (55 * (p?.rx ?? 0)) / peak}
                      height={(55 * (p?.rx ?? 0)) / peak}
                      fill="var(--green)"
                    />
                  </g>
                ))}
              </svg>
            </>
          ) : (
            <p>没有可读取的网卡计数器</p>
          )}
          <h4>
            <HardDrive />
            磁盘空间
          </h4>
          {v.disks.length ? (
            v.disks.map((d) =>
              gauge(
                d.path,
                Math.round((1 - d.free / d.total) * 100),
                'accent',
                bytes(d.free) + ' 可用 / ' + bytes(d.total),
              ),
            )
          ) : (
            <p>当前 SFTP 服务未提供磁盘容量</p>
          )}
          <p className="sampled-at">更新于 {time} · 每 5 秒采样</p>
        </>
      )}
    </div>
  )
}

function TableInfo({
  tab,
  active,
  cycle,
  objects,
  notify,
  refreshObjects,
  readColumns,
}: Props & { cycle: number }) {
  const list = objects ?? []
  const [selected, choose] = useState(tab.object || '')
  const mysql = tab.profile.kind === 'mysql'
  const table =
    list.find((o) => o.name === selected) ??
    (mysql ? undefined : (list.find((o) => o.type === 'table') ?? list[0]))
  const name = table?.name
  useEffect(() => {
    choose(tab.object || '')
    search('')
  }, [tab.profile.id, tab.profile.database, tab.object])
  const [change, edit] = useState<DesignChange>()
  const [revision, reload] = useState(0)
  const [view, select] = useState('字段')
  const [info, set] = useState<TableDetails>()
  const [err, report] = useState('')
  const [term, search] = useState('')
  const [copied, mark] = useState(false)
  const fields = useMemo(
    () => table?.columns?.filter((c) => c.name.toLowerCase().includes(term.toLowerCase())) || [],
    [table, term],
  )
  const lastRefresh = useRef(cycle)
  useEffect(() => {
    if (!active || !name || !mysql) return
    const force = lastRefresh.current !== cycle
    lastRefresh.current = cycle
    if (table?.columns && !force) return
    let live = true
    // A table page already carries the field list. Allow that request to finish first.
    const timer = window.setTimeout(
      () => {
        void readColumns(tab.profile, name, force).catch((e) => {
          if (live) report(message(e))
        })
      },
      !force && name === tab.object && tab.objectType ? 650 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [
    active,
    name,
    tab.profile.id,
    tab.profile.database,
    cycle,
    !!table?.columns,
    readColumns,
    tab.object,
    tab.objectType,
  ])
  useEffect(() => {
    if (!active || !name) return
    let live = true
    set(undefined)
    report('')
    mark(false)
    if (view === '字段') return
    window.pier
      .details(dbTarget(tab.profile), name)
      .then((data) => {
        if (live) set(data)
      })
      .catch((e) => {
        if (live) report(message(e))
      })
    return () => {
      live = false
    }
  }, [active, tab.profile.id, tab.profile.database, name, cycle, table, revision, view])
  async function copy() {
    if (!info) return
    try {
      await navigator.clipboard.writeText(info.ddl)
      mark(true)
      notify('已复制 DDL')
    } catch (e) {
      notify(message(e), true)
    }
  }
  if (!table)
    return (
      <>
        {!!list.length && (
          <div className="inspect-choice">
            <select aria-label="查看表详情" value="" onChange={(e) => choose(e.target.value)}>
              <option value="" disabled>
                选择数据表
              </option>
              {list.map((o) => (
                <option key={o.name}>{o.name}</option>
              ))}
            </select>
          </div>
        )}
        <p className="inspect-error">从左侧展开数据库，点击表名查看字段、索引和 DDL。</p>
      </>
    )
  return (
    <>
      <div className="inspect-choice">
        <select
          aria-label="查看表详情"
          value={name}
          onChange={(e) => {
            choose(e.target.value)
            search('')
          }}
        >
          {list.map((o) => (
            <option key={o.name}>{o.name}</option>
          ))}
        </select>
        <div>
          {info?.database || (mysql ? tab.profile.database : 'main')}
          <ChevronRight size={12} />
          {info?.engine || table.type}
          <span className="grow" />
          {table.columns?.length} 个字段
        </div>
      </div>
      <div className="inspect-tabs">
        {['字段', '索引', 'DDL'].map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => select(v)}>
            {v}
          </button>
        ))}
      </div>
      {view === '字段' ? (
        <>
          <label className="inspect-search">
            <Search size={13} />
            <input placeholder="筛选字段" value={term} onChange={(e) => search(e.target.value)} />
          </label>
          <div className="inspect-scroll fields">
            {fields.map((c) => (
              <div key={c.name} className="inspect-field">
                {c.primary ? <KeyRound className="pk" size={13} /> : <Columns3 size={13} />}
                <span title={c.name}>{c.name}</span>
                <code title={c.type}>{c.type || '—'}</code>
              </div>
            ))}
            {!fields.length && <p>{err || (!table.columns ? '正在读取字段…' : '无匹配字段')}</p>}
          </div>
        </>
      ) : err ? (
        <p className="inspect-error">{err}</p>
      ) : !info ? (
        <p className="inspect-error">正在读取表定义…</p>
      ) : view === 'DDL' ? (
        <>
          <div className="ddl-copy">
            <small>原始定义</small>
            <button onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />}复制 DDL</button>
          </div>
          <pre className="ddl-text">{info.ddl}</pre>
        </>
      ) : (
        <div className="inspect-scroll">
          {table.type === 'table' && !info.error && (
            <div className="index-head">
              <span>{info.indexes.length} 个索引</span>
              <button className="accent-tool" onClick={() => edit(indexChange())}>
                <Plus size={14} />
                新增索引
              </button>
            </div>
          )}
          {info.error && <p>{info.error}</p>}
          {info.indexes.map((i) => (
            <div
              className="inspect-index"
              key={i.name}
              onDoubleClick={() => {
                if (!i.locked && !info.error) edit(indexChange(i))
              }}
            >
              <b>
                <Layers size={14} />
                <span>{i.name}</span>
                {i.locked || info.error ? (
                  <small title="主键或特殊索引需使用 SQL 修改">
                    <LockKeyhole size={12} />
                    只读
                  </small>
                ) : (
                  <button aria-label={'编辑索引 ' + i.name} onClick={() => edit(indexChange(i))}>
                    <Pencil size={13} />
                    编辑
                  </button>
                )}
              </b>
              <small>{i.name === 'PRIMARY' ? '主键' : i.unique ? '唯一索引' : '普通索引'}</small>
              <code>{i.columns.join(', ')}</code>
            </div>
          ))}
          {!info.indexes.length && !info.error && (
            <p>{table.type === 'view' ? '视图只支持查看' : '没有独立索引'}</p>
          )}
          {change && (
            <DesignEditor
              initial={change}
              profile={tab.profile}
              table={table.name}
              fields={table.columns?.map((c) => c.name) ?? []}
              close={() => edit(undefined)}
              saved={() => {
                edit(undefined)
                notify(name + ' · 索引已更新')
                reload((n) => n + 1)
                void refreshObjects(tab.profile.id, tab.profile.database)
              }}
            />
          )}
        </div>
      )}
    </>
  )
}
