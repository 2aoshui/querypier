import { useState, useEffect } from 'react'
import {
  Cpu,
  MemoryStick,
  ChevronDown,
  ChevronRight,
  Plus,
  Power,
  Settings2,
  Search,
  FolderOpen,
  Layers,
  Table2,
  View,
  KeyRound,
  RefreshCw,
  Hash,
  Columns3,
  LoaderCircle,
  Monitor,
} from 'lucide-react'
import { Engine } from './Dialogs'
import { engines, isSql, type Objects, type Tab } from './model'
import type { Profile, DbObject } from '../shared/types'
import { sampleIds } from '../shared/api'

function Meter({ data, color, label }: { data: number[]; color: string; label: string }) {
  const x = (i: number) => (i * 98) / Math.max(1, data.length - 1) + 1
  const points = data.map((v, i) => x(i) + ',' + (30 - v * 0.28)).join(' ')
  return (
    <div className="meter" style={{ color }}>
      <div>
        {label === 'CPU' ? <Cpu /> : <MemoryStick />}
        {label}
        <b>{data.at(-1) ?? '–'}%</b>
      </div>
      <svg viewBox="0 0 100 32" preserveAspectRatio="none">
        {data.map((v, i) => (
          <rect
            key={i}
            x={x(i) - 1}
            y={30 - v * 0.28}
            height={v * 0.28 + 1}
            width={2}
            rx="0.75"
            fill="currentColor"
            opacity=".32"
          />
        ))}
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </div>
  )
}
function Resources() {
  const [cpu, updateCpu] = useState<number[]>([]),
    [ram, updateRam] = useState<number[]>([])
  useEffect(() => {
    function poll() {
      window.pier
        .stats()
        .then((d) => {
          updateCpu((a) => [...a.slice(-24), d.cpu])
          updateRam((a) => [...a.slice(-24), d.ram])
        })
        .catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 2000)
    return () => clearInterval(timer)
  }, [])
  return (
    <section className="stats">
      <span>
        <Monitor />
        本机资源
      </span>
      <div>
        <Meter data={cpu} label="CPU" color="var(--accent)" />
        <Meter data={ram} label="内存" color="var(--green)" />
      </div>
    </section>
  )
}
function Node({ p, o, selected, open }: { p: Profile; o: DbObject; selected: boolean; open: () => void }) {
  const [expanded, expand] = useState(false)
  const Icon = o.type === 'table' ? Table2 : o.type === 'view' ? View : p.kind === 'redis' ? KeyRound : Layers
  return (
    <>
      <div className={'tree-row object ' + (selected ? 'selected' : '')}>
        {o.columns?.length ? (
          <button title="查看字段" onClick={() => expand(!expanded)}>
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span style={{ width: 16 }} />
        )}
        <button className="link" onClick={open} title={o.name}>
          <Icon size={14} />
          <span>{o.name}</span>
        </button>
        {!isSql(p) && <small>{o.type}</small>}
      </div>
      {expanded &&
        o.columns?.map((c) => (
          <div className="tree-row column" key={c.name} title={c.name + ' ' + c.type}>
            {c.primary ? (
              <KeyRound size={12} color="var(--number)" />
            ) : /int|real|decimal/i.test(c.type) ? (
              <Hash size={12} />
            ) : (
              <Columns3 size={12} />
            )}
            <span>{c.name}</span>
            <small>{c.type}</small>
          </div>
        ))}
    </>
  )
}
interface Props {
  profiles: Profile[]
  online: string[]
  objects: Objects
  current?: Tab
  busy: string[]
  add: () => void
  edit: (profile: Profile) => void
  connect: (profile: Profile, object?: DbObject) => void
  disconnect: (id: string) => void
  refresh: (id: string) => void
}
export function Sidebar({
  profiles,
  online,
  objects,
  current,
  busy,
  add,
  edit,
  connect,
  disconnect,
  refresh,
}: Props) {
  const [term, search] = useState('')
  const [collapsed, toggle] = useState<string[]>([])
  const flip = (key: string) => toggle((a) => (a.includes(key) ? a.filter((k) => k !== key) : [...a, key]))
  const matches = (input: string) => input.toLowerCase().includes(term.toLowerCase())
  const groups = Map.groupBy(profiles, (p) => p.group || '我的连接')
  return (
    <aside>
      <div className="side-title">
        连接管理
        <div className="grow" />
        <button className="mini-add" onClick={add} title="新建连接 (Ctrl+N)">
          <Plus size={15} />
          新建连接
        </button>
      </div>
      <label className="search">
        <Search />
        <input
          aria-label="搜索连接或对象"
          placeholder="搜索连接或对象"
          value={term}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="tree">
        {Array.from(groups).map(([name, list]) => {
          const children = list.filter(
            (p) =>
              matches(p.name + ' ' + engines[p.kind].label + ' ' + name) ||
              (objects[p.id] || []).some((o) => matches(o.name)),
          )
          if (!children.length) return null
          const key = 'group_' + name
          return (
            <section key={name}>
              <button className="group" onClick={() => flip(key)}>
                {collapsed.includes(key) ? <ChevronRight /> : <ChevronDown />}
                <FolderOpen />
                {name}
                <small>{children.length}</small>
              </button>
              {!collapsed.includes(key) &&
                children.map((p) => {
                  const id = p.id,
                    on = online.includes(id),
                    show = on && !collapsed.includes(id),
                    here = current?.profile.id === id
                  const content =
                    objects[id]?.filter(
                      (o) => matches(o.name) || matches(p.name + ' ' + engines[p.kind].label + ' ' + name),
                    ) || []
                  return (
                    <div className="connection" key={id}>
                      <div className={'tree-row profile ' + (here ? 'here' : '')}>
                        <button
                          className="toggle"
                          title={on ? '展开或折叠' : '连接'}
                          onClick={() => (on ? flip(id) : connect(p))}
                        >
                          {show && p.kind !== 'ssh' ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </button>
                        <button
                          className="link"
                          onClick={() => {
                            if (collapsed.includes(id)) flip(id)
                            connect(p)
                          }}
                          title={engines[p.kind].label + ' · ' + p.name}
                        >
                          <div className="engine">
                            <Engine kind={p.kind} />
                            {on && <i />}
                          </div>
                          <span>{p.name}</span>
                        </button>
                        {busy.includes(id) ? (
                          <LoaderCircle className="spin" />
                        ) : (
                          <>
                            <small>{engines[p.kind].label}</small>
                            <div className="tree-actions">
                              {on && p.kind !== 'ssh' && (
                                <button title="刷新对象" onClick={() => refresh(id)}>
                                  <RefreshCw size={13} />
                                </button>
                              )}
                              {on ? (
                                <button title="断开" onClick={() => disconnect(id)}>
                                  <Power size={14} />
                                </button>
                              ) : (
                                !sampleIds.includes(id) && (
                                  <button title="管理连接" onClick={() => edit(p)}>
                                    <Settings2 size={14} />
                                  </button>
                                )
                              )}
                            </div>
                          </>
                        )}
                      </div>
                      {show && p.kind !== 'ssh' && (
                        <div className="branch">
                          {content.map((o) => (
                            <Node
                              p={p}
                              o={o}
                              key={o.name}
                              selected={here && o.name === current?.object}
                              open={() => connect(p, o)}
                            />
                          ))}
                          {!content.length && <div className="no-objects">未找到对象</div>}
                        </div>
                      )}
                    </div>
                  )
                })}
            </section>
          )
        })}
      </div>
      <Resources />
    </aside>
  )
}
