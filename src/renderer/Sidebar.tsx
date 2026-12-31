import { ColumnContext, ObjectContext, objectItems, type ObjectProps } from './ObjectActions'
import { useContext, useState, useRef, useEffect, type DragEvent, type MouseEvent } from 'react'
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
  FolderPlus,
  FolderInput,
  Pencil,
  Trash2,
  MoreHorizontal,
  Folder,
  PlugZap,
  ListCollapse,
  ListTree,
  SquareTerminal,
  X,
} from 'lucide-react'
import { Engine } from './Dialogs'
import { GroupDialog, orderGroups, type GroupEdit } from './GroupDialog'
import { ContextMenu, type MenuState } from './ContextMenu'
import { message, type Notify } from './model'
import type { GroupChange } from '../shared/types'
import { schemaKey, engines, isSql, type Objects, type Tab } from './model'
import type { Profile, DbObject } from '../shared/types'
import { sampleIds } from '../shared/api'

const profileType = 'application/x-querypier-profile'
type ProfileDrop = Extract<GroupChange, { op: 'move' | 'reorder' }>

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
function Node({
  p,
  o,
  selected,
  open,
}: {
  p: Profile
  o: DbObject
  selected: boolean
  open: (query?: boolean) => void
}) {
  const menu = useContext(ObjectContext)
  function pick(clicks: number) {
    if (!isSql(p) || clicks <= 1) open()
  }
  const [expanded, expand] = useState(false)
  const read = useContext(ColumnContext)
  const [err, report] = useState('')
  function fetchColumns() {
    report('')
    if (p.kind === 'mysql') void read?.(p, o.name).catch((e) => report(message(e)))
  }
  useEffect(() => {
    if (expanded && !o.columns) fetchColumns()
  }, [expanded, o])
  const Icon = o.type === 'table' ? Table2 : o.type === 'view' ? View : p.kind === 'redis' ? KeyRound : Layers
  return (
    <>
      <div
        onContextMenu={(e) => {
          menu(e, p, o)
        }}
        className={'tree-row object ' + (selected ? 'selected' : '')}
      >
        {o.columns?.length || p.kind === 'mysql' ? (
          <button title="查看字段" onClick={() => expand(!expanded)}>
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span style={{ width: 16 }} />
        )}
        <button
          className="link"
          onClick={(e) => pick(e.detail)}
          onDoubleClick={() => {
            if (isSql(p)) open(true)
          }}
          title={o.comment ? o.name + '\n' + o.comment : o.name}
        >
          <Icon size={14} />
          <span className="obj-name">{o.name}</span>
          {o.comment && <small className="tree-comment">{o.comment}</small>}
        </button>
        {!isSql(p) && <small>{o.type}</small>}
      </div>
      {expanded && !o.columns && (
        <button
          className={'no-objects' + (err ? ' error' : '')}
          title={err}
          disabled={!err}
          onClick={fetchColumns}
        >
          {err ? '加载字段失败，点击重试' : '读取字段中…'}
        </button>
      )}
      {expanded &&
        o.columns?.map((c) => (
          <div
            onContextMenu={(e) => menu(e, p, o, c)}
            className="tree-row column"
            key={c.name}
            title={c.comment ? c.name + ' ' + c.type + '\n' + c.comment : c.name + ' ' + c.type}
          >
            {c.primary ? (
              <KeyRound size={12} color="var(--number)" />
            ) : /int|real|decimal/i.test(c.type) ? (
              <Hash size={12} />
            ) : (
              <Columns3 size={12} />
            )}
            <span className="col-name">{c.name}</span>
            {c.comment && <small className="col-comment">{c.comment}</small>}
            <small className="col-type">{c.type}</small>
          </div>
        ))}
    </>
  )
}
interface Props extends ObjectProps {
  resize: React.ReactNode
  profiles: Profile[]
  online: string[]
  lostMysql: string[]
  objects: Objects
  current?: Tab
  busy: string[]
  paths: string[]
  openSchema: (profile: Profile, newQuery?: boolean) => void
  reload: () => Promise<Profile[]>
  notify: Notify
  remove: (profile: Profile) => void
  add: (path?: string) => void
  edit: (profile: Profile) => void
  openNewTerminal: (profile: Profile) => void

  disconnect: (id: string) => void
  refresh: (id: string) => void
}
export function Sidebar({
  resize,
  action,
  defaults,
  readColumns,
  profiles,
  online,
  lostMysql,
  objects,
  current,
  busy,
  add,
  paths,
  reload,
  notify,
  remove,
  loadSchema,
  openSchema,
  edit,
  openNewTerminal,
  connect,
  disconnect,
  refresh,
}: Props) {
  const [term, search] = useState('')
  const tree = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [searchClosed, setSearchClosed] = useState<string[]>([])
  const [collapsed, toggle] = useState<string[]>([])
  const folded = term ? searchClosed : collapsed
  function clearSearch() {
    search('')
    setSearchClosed([])
    if (tree.current) tree.current.scrollTop = 0
    searchInput.current?.focus()
  }
  function flipVisible(k: string) {
    if (!term) return flip(k)
    setSearchClosed((a) => (a.includes(k) ? a.filter((x) => x !== k) : [...a, k]))
  }
  const flip = (key: string) => toggle((a) => (a.includes(key) ? a.filter((k) => k !== key) : [...a, key]))
  const matches = (input?: string) => !!input && input.toLowerCase().includes(term.toLowerCase())
  const matchObject = (o: DbObject) =>
    matches(o.name) || matches(o.comment) || !!o.columns?.some((c) => matches(c.name) || matches(c.comment))
  const groups = Map.groupBy(profiles, (p) => p.group || '我的连接')
  const [menu, setMenu] = useState<MenuState>()
  const [dialog, show] = useState<GroupEdit>()
  const dragging = useRef<{ id: string; group: string } | null>(null)
  const [drop, highlight] = useState<{ key: string; position: 'before' | 'after' | 'move' }>()
  const [selectedId, selectProfile] = useState('')
  const keys = paths.map((path) => 'group_' + path)
  const create = (path = '') => show({ op: 'create', path })
  function openProfile(p: Profile, on: boolean) {
    selectProfile(p.id)
    if (p.kind === 'ssh' && on) {
      openNewTerminal(p)
      return
    }
    if (folded.includes(p.id)) flipVisible(p.id)
    connect(p)
  }
  async function change(action: GroupChange) {
    await window.pier.changeGroup(action)
    await reload()
    if (action.op === 'reorder') return
    const target = action.op === 'create' ? action.path : action.op === 'delete' ? '未分组' : action.to
    toggle((a) =>
      a.filter(
        (k) =>
          !k.startsWith('group_') || (k !== 'group_' + target && !('group_' + target).startsWith(k + '/')),
      ),
    )
    search('')
    notify(
      { move: '已移动连接', rename: '已重命名分组', create: '已新建分组', delete: '已删除分组，连接已保留' }[
        action.op
      ],
    )
  }
  function endDrag() {
    dragging.current = null
    highlight(undefined)
  }
  function dropHandlers(group: string, row?: Profile) {
    const key = row?.id ?? 'group_' + group
    const marker = drop?.key === key ? drop.position : undefined
    function destination(e: DragEvent): ProfileDrop | undefined {
      const source = dragging.current
      if (!source || !e.dataTransfer.types.includes(profileType)) return
      if (source.group !== group) {
        if (!row) return { op: 'move', id: source.id, to: group }
        return
      }
      const target = row ?? groups.get(group)?.[0]
      if (!target || target.id === source.id) return
      const { top, height } = e.currentTarget.getBoundingClientRect()
      const position = row && e.clientY > top + height / 2 ? 'after' : 'before'
      return { op: 'reorder', id: source.id, targetId: target.id, position }
    }
    return {
      'data-drop': marker,
      onDragOver(e: DragEvent) {
        const action = destination(e)
        if (!action) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const position = action.op === 'move' ? 'move' : action.position
        if (position !== marker) highlight({ key, position })
      },
      onDragLeave(e: DragEvent) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) highlight(undefined)
      },
      onDrop(e: DragEvent) {
        const action = destination(e)
        endDrag()
        if (!action || e.dataTransfer.getData(profileType) !== action.id) return
        e.preventDefault()
        void change(action).catch((error) => notify(message(error), true))
      },
    }
  }
  const services = { notify, openSchema, connect, refresh, loadSchema, action, defaults, readColumns }
  const objectMenu: React.ContextType<typeof ObjectContext> = (e, p, o, field) => {
    e.preventDefault()
    e.stopPropagation()
    const title = [p.kind === 'mysql' ? p.database : p.name, o?.name, field?.name].filter(Boolean).join(' / ')
    setMenu({ x: e.clientX, y: e.clientY, title, items: objectItems(services, p, o, field) })
  }
  function context(e: MouseEvent, path?: string, p?: Profile) {
    e.preventDefault()
    e.stopPropagation()
    const on = p && online.includes(p.id),
      sample = !!p && sampleIds.includes(p.id)
    const base = [
      { label: '新建连接', icon: Plus, run: () => add(path) },
      { label: '新建分组', icon: FolderPlus, run: () => create() },
    ]
    const items: MenuState['items'] = p
      ? [
          {
            label: on ? '打开连接' : '连接',
            icon: PlugZap,
            run: () => {
              if (folded.includes(p.id)) flipVisible(p.id)
              connect(p)
            },
          },
          ...(p.kind === 'ssh'
            ? [{ label: '新开终端窗口', icon: SquareTerminal, run: () => openNewTerminal(p) }]
            : []),
          ...(on && isSql(p)
            ? objectItems(services, p).slice(0, p.kind === 'mysql' && !p.database ? 1 : 2)
            : []),
          { label: '移动到分组', icon: FolderInput, run: () => show({ op: 'move', profile: p }) },
          ...(on && p.kind !== 'ssh'
            ? [{ label: '刷新对象', icon: RefreshCw, run: () => refresh(p.id) }]
            : []),
          ...(on ? [{ label: '断开连接', icon: Power, run: () => disconnect(p.id) }] : []),
          null,
          ...(!sample ? [{ label: '编辑连接', disabled: on, icon: Pencil, run: () => edit(p) }] : []),
          { label: '删除连接', icon: Trash2, danger: true, run: () => remove(p) },
        ]
      : [
          ...base,
          ...(path
            ? [
                { label: '新建子分组', icon: Folder, run: () => create(path) },
                { label: '重命名分组', icon: Pencil, run: () => show({ op: 'rename', path }) },
              ]
            : []),
          null,
          { label: '展开全部', icon: ListTree, run: () => (term ? setSearchClosed([]) : toggle([])) },
          { label: '折叠全部', icon: ListCollapse, run: () => (term ? setSearchClosed(keys) : toggle(keys)) },
          ...(path
            ? [
                null,
                { label: '删除分组', icon: Trash2, danger: true, run: () => show({ op: 'delete', path }) },
              ]
            : []),
        ]
    setMenu({ x: e.clientX, y: e.clientY, title: p?.name || path || '连接管理', items })
  }
  return (
    <aside
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          e.stopPropagation()
          searchInput.current?.focus()
          searchInput.current?.select()
        }
      }}
    >
      {resize}
      <div className="side-title">
        连接管理
        <div className="grow" />
        <button className="new-group" title="新建分组" onClick={() => create()}>
          <FolderPlus size={16} />
        </button>
        <button className="mini-add" onClick={() => add()} title="新建连接 (Ctrl+N)">
          <Plus size={15} />
          新建连接
        </button>
      </div>
      <label className="search">
        <Search />
        <input
          ref={searchInput}
          aria-label="搜索连接或对象"
          placeholder="搜索连接或对象 (Ctrl+F)"
          value={term}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && term) {
              e.preventDefault()
              clearSearch()
            }
          }}
          onChange={(e) => {
            search(e.target.value)
            setSearchClosed([])
            if (tree.current) tree.current.scrollTop = 0
          }}
        />
        {term && (
          <button
            type="button"
            className="search-clear"
            aria-label="清空搜索"
            title="清空搜索 (Esc)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearSearch}
          >
            <X size={13} />
          </button>
        )}
      </label>
      <ObjectContext.Provider value={objectMenu}>
        <ColumnContext.Provider value={readColumns}>
          <div className="tree" ref={tree} onContextMenu={(e) => context(e)}>
            {orderGroups(paths).map((name) => {
              const list = groups.get(name) || []
              const parts = name.split('/')
              if (parts.slice(1).some((_, i) => folded.includes('group_' + parts.slice(0, i + 1).join('/'))))
                return null
              const matching = (p: Profile, o: DbObject) =>
                matchObject(o) ||
                (p.kind === 'mysql' && objects[schemaKey(p.id, o.name)]?.some((t) => matchObject(t)))
              const children = list.filter(
                (p) =>
                  matches(p.name + ' ' + engines[p.kind].label + ' ' + name) ||
                  (objects[p.id] || []).some((o) => matching(p, o)),
              )
              if (
                term &&
                !children.length &&
                !matches(name) &&
                !profiles.some(
                  (p) =>
                    p.group?.startsWith(name + '/') &&
                    (matches(p.group + ' ' + p.name + ' ' + engines[p.kind].label) ||
                      (objects[p.id] || []).some((o) => matching(p, o))),
                )
              )
                return null
              const key = 'group_' + name
              return (
                <section key={name} style={{ marginLeft: Math.min((parts.length - 1) * 13, 78) }}>
                  <div className="group-entry" onContextMenu={(e) => context(e, name)}>
                    <button
                      className="group"
                      title={name}
                      aria-expanded={!folded.includes(key)}
                      onClick={() => flipVisible(key)}
                      {...dropHandlers(name)}
                    >
                      {folded.includes(key) ? <ChevronRight /> : <ChevronDown />}
                      {folded.includes(key) ? <Folder /> : <FolderOpen />}
                      <span>{term ? parts.join(' / ') : parts.at(-1)}</span>
                      <small>
                        {profiles.filter((p) => p.group === name || p.group?.startsWith(name + '/')).length}
                      </small>
                    </button>
                    <button title="分组管理" className="group-menu" onClick={(e) => context(e, name)}>
                      <MoreHorizontal size={15} />
                    </button>
                  </div>
                  {!folded.includes(key) &&
                    children.map((p) => {
                      const id = p.id,
                        on = online.includes(id),
                        lost = lostMysql.includes(id),
                        show = on && !folded.includes(id),
                        here = current?.profile.id === id
                      const openHint = !on ? '双击连接' : p.kind === 'ssh' ? '双击新开终端' : '双击打开'
                      const content =
                        objects[id]?.filter(
                          (o) => matching(p, o) || matches(p.name + ' ' + engines[p.kind].label + ' ' + name),
                        ) || []
                      return (
                        <div className="connection" key={id}>
                          <div
                            className={
                              'tree-row profile' +
                              (here ? ' here' : '') +
                              (selectedId === id ? ' selected' : '')
                            }
                            draggable
                            {...dropHandlers(name, p)}
                            onDragStart={(e) => {
                              dragging.current = { id, group: name }
                              e.dataTransfer.setData(profileType, id)
                              e.dataTransfer.effectAllowed = 'move'
                            }}
                            onDragEnd={endDrag}
                            onContextMenu={(e) => {
                              selectProfile(id)
                              context(e, name, p)
                            }}
                          >
                            <button
                              className="toggle"
                              title={on && p.kind !== 'ssh' ? '展开或折叠' : '双击连接'}
                              onClick={() => {
                                selectProfile(id)
                                if (on && p.kind !== 'ssh') flipVisible(id)
                              }}
                              onDoubleClick={() => {
                                if (!on || p.kind === 'ssh') openProfile(p, on)
                              }}
                            >
                              {show && p.kind !== 'ssh' ? (
                                <ChevronDown size={13} />
                              ) : (
                                <ChevronRight size={13} />
                              )}
                            </button>
                            <button
                              className="link"
                              onClick={() => selectProfile(id)}
                              onDoubleClick={() => openProfile(p, on)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  openProfile(p, on)
                                }
                              }}
                              title={`${engines[p.kind].label} · ${p.name}（${openHint}，拖动排序）`}
                            >
                              <div className="engine">
                                <Engine kind={p.kind} />
                                {on && !lost && <i />}
                              </div>
                              <span>{p.name}</span>
                            </button>
                            {busy.includes(id) ? (
                              <LoaderCircle className="spin" />
                            ) : (
                              <>
                                <small>{lost ? '待重连' : engines[p.kind].label}</small>
                                <div className="tree-actions">
                                  {on && p.kind === 'ssh' && (
                                    <button title="新开终端窗口" onClick={() => openNewTerminal(p)}>
                                      <Plus size={14} />
                                    </button>
                                  )}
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
                                    <>
                                      {!sampleIds.includes(id) && (
                                        <button title="管理连接" onClick={() => edit(p)}>
                                          <Settings2 size={14} />
                                        </button>
                                      )}
                                      <button title="删除连接" onClick={() => remove(p)}>
                                        <Trash2 size={13} />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                          {show && p.kind !== 'ssh' && (
                            <div className="branch" onClick={() => selectProfile('')}>
                              {content.map((o) =>
                                o.type === 'database' ? (
                                  <SchemaNode
                                    key={o.name}
                                    profile={p}
                                    db={o}
                                    contents={objects[schemaKey(id, o.name)]}
                                    current={here ? current : undefined}
                                    load={loadSchema}
                                    open={openSchema}
                                    connect={connect}
                                    filter={
                                      matches(o.name) ||
                                      matches(p.name + ' ' + engines[p.kind].label + ' ' + name)
                                        ? ''
                                        : term
                                    }
                                  />
                                ) : (
                                  <Node
                                    p={p}
                                    o={o}
                                    key={o.name}
                                    selected={here && o.name === current?.object}
                                    open={(query) => connect(p, o, query)}
                                  />
                                ),
                              )}
                              {!content.length && (
                                <div className="no-objects">
                                  {!objects[id]
                                    ? '读取中…'
                                    : p.kind === 'mysql' && !term
                                      ? '此账号没有可见数据库'
                                      : '未找到对象'}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                </section>
              )
            })}
          </div>
        </ColumnContext.Provider>
      </ObjectContext.Provider>
      <Resources />
      {menu && <ContextMenu menu={menu} close={() => setMenu(undefined)} />}
      {dialog && (
        <GroupDialog
          action={dialog}
          groups={paths}
          profiles={profiles}
          apply={change}
          close={() => show(undefined)}
        />
      )}
    </aside>
  )
}

function SchemaNode({
  profile,
  db,
  contents,
  current,
  filter,
  load,
  open,
  connect,
}: {
  profile: Profile
  db: DbObject
  contents?: DbObject[]
  current?: Tab
  filter: string
  load: Props['loadSchema']
  open: Props['openSchema']
  connect: Props['connect']
}) {
  const menu = useContext(ObjectContext)
  const [shown, toggle] = useState(!!db.active || current?.profile.database === db.name)
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const p = { ...profile, database: db.name }
  const selected = current?.profile.database === db.name
  const query = filter.toLowerCase()
  const children = contents?.filter(
    (o) =>
      o.name.toLowerCase().includes(query) ||
      (o.comment && o.comment.toLowerCase().includes(query)) ||
      !!o.columns?.some(
        (c) => c.name.toLowerCase().includes(query) || (c.comment && c.comment.toLowerCase().includes(query)),
      ),
  )
  const [hiddenFilter, hideFilter] = useState(false)
  useEffect(() => hideFilter(false), [filter])
  const expanded = filter ? !hiddenFilter : shown
  async function fetchList(force = false) {
    report('')
    wait(true)
    try {
      await load(profile.id, db.name, force)
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  function flip() {
    if (filter) {
      hideFilter(!hiddenFilter)
      return
    }
    if (!shown) {
      if (!busy) void fetchList()
      open(p)
    }
    toggle(!shown)
  }
  useEffect(() => {
    if (selected && !contents && !busy && !err && !db.active) void fetchList()
  }, [selected, db.active])
  return (
    <div className="mysql-database">
      <div onContextMenu={(e) => menu(e, p)} className={'tree-row schema-line' + (selected ? ' in-use' : '')}>
        <button className="link" aria-expanded={expanded} onClick={flip} title={db.name}>
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Engine kind="mysql" size={14} />
          <span>{db.name}</span>
        </button>
        {busy ? (
          <LoaderCircle className="spin" size={12} />
        ) : (
          <>
            <small>{filter ? children?.length : contents?.length}</small>
            <div className="schema-actions">
              <button
                title="在此库新建查询"
                onClick={() => {
                  open(p, true)
                }}
              >
                <Plus size={13} />
              </button>
              <button
                title="刷新库"
                onClick={() => {
                  toggle(true)
                  void fetchList(true)
                }}
              >
                <RefreshCw size={12} />
              </button>
            </div>
          </>
        )}
      </div>
      {expanded && (
        <div className="schema-branch">
          {err ? (
            <button className="no-objects error" title={err} onClick={() => void fetchList()}>
              加载失败，点击重试
            </button>
          ) : !contents ? (
            <button className="no-objects" onClick={() => void fetchList()} disabled={busy}>
              {busy ? '正在读取…' : '读取表和视图'}
            </button>
          ) : !children?.length ? (
            <div className="no-objects">{filter ? '没有匹配的表' : '无可见表或视图'}</div>
          ) : (
            children.map((o) => (
              <Node
                key={o.name}
                p={p}
                o={o}
                selected={selected && current?.object === o.name}
                open={(query) => connect(p, o, query)}
              />
            ))
          )}
        </div>
      )}
    </div>
  )
}
