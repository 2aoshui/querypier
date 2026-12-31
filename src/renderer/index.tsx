import { useState, useEffect, useRef, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Plus,
  Sun,
  Moon,
  X,
  Minus,
  Square,
  PanelLeft,
  LayoutGrid,
  FileCode2,
  Table2,
  Route,
  SquareTerminal,
  CheckCircle2,
  AlertCircle,
  Settings2,
  Trash2,
  PlugZap,
  Power,
  ArrowUpRight,
  HardDrive,
  ShieldCheck,
  Check,
  Pin,
} from 'lucide-react'
import { sampleIds } from '../shared/api'
import type { Profile, DbObject, Kind } from '../shared/types'
import { Inspector } from './Inspector'
import { RemoteEditorProvider } from './RemoteEditor'
import { Terminal } from './Terminal'
import { TableBrowser } from './TableBrowser'
import { Workbench } from './Workbench'
import { Sidebar } from './Sidebar'
import { Modal, Engine, Connection, blank } from './Dialogs'
import {
  objectList,
  schemaKey,
  engines,
  initial,
  inspect,
  message,
  isSql,
  gatewayFor,
  gatewayLabel,
  effectiveSslMode,
  type Tab,
  type Objects,
} from './model'
import './style.css'
import './dialog.css'
import './features.css'
import { TabStrip } from './TabStrip'
import { ConnectionActionModal, TabActions, type TabAction } from './TabActions'
import { resolveDisconnectTabs } from './drafts'
import './menus.css'
import { Settings as Gear } from 'lucide-react'
import { Settings, usePreferences } from './Settings'
import { UpdateDialog, useUpdater } from './Updater'
import { ObjectDialog, type ObjectAction } from './ObjectActions'
import type { TableRequest } from './model'
import './settings.css'
import { SchemaCache } from './SchemaCache'

const pier = window.pier
function Mark() {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
      <path d="M3 10 16 3l13 7v12l-13 7-13-7Z" stroke="var(--accent)" strokeWidth="2.4" strokeLinejoin="round" />
      <path
        d="m9 12 5 4-5 4M17 20h6"
        stroke="var(--accent)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function App() {
  const [side, toggle] = useState(true)
  const prefs = usePreferences(side)
  const { wrap, changeLayout } = prefs
  const light = prefs.theme.light
  const [settings, configure] = useState(false)
  const [operation, act] = useState<ObjectAction>()
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [online, update] = useState<string[]>([])
  const [lostMysql, setLostMysql] = useState<string[]>([])
  const [busy, spin] = useState<string[]>([])
  const [objects, catalog] = useState<Objects>({})
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, select] = useState('')
  const [closing, setClosing] = useState('')
  const [groupPaths, setGroups] = useState<string[]>([])
  const [menu, setMenu] = useState<TabAction>()
  const savers = useRef(new Map<string, () => Promise<boolean>>())
  const dirty = tabs.some((t) => t.dirty)
  useEffect(() => {
    if (!dirty) return
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = false
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])
  const [dialog, open] = useState<{
    p: Profile
    type: 'edit' | 'login' | 'delete' | 'disconnect'
    reconnectTabId?: string
  }>()
  const [notice, toast] = useState<{ text: string; error?: boolean }>()
  const timer = useRef<number>(0)
  const current = tabs.find((t) => t.id === active)
  const p = current?.profile
  const notify = useCallback((text: string, error = false) => {
    toast({ text, error })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => toast(undefined), error ? 7500 : 3500)
  }, [])
  const [showUpdate, setShowUpdate] = useState(false)
  const updater = useUpdater(notify)
  const updateAvailable =
    updater.state.status === 'available' ||
    updater.state.status === 'downloading' ||
    updater.state.status === 'downloaded'
  async function reload() {
    const [list, paths] = await Promise.all([pier.profiles(), pier.groups()])
    setGroups(paths)
    setProfiles(list)
    return list
  }
  const [schemas] = useState(
    () => new SchemaCache(pier, (key, list) => catalog((old) => ({ ...old, [key]: list }))),
  )
  const loadSchema = useCallback(
    (id: string, db: string, force = false) => schemas.load(id, db, force),
    [schemas],
  )
  const readColumns = useCallback(
    (p: Profile, name: string, force = false) => schemas.get(p, name, force),
    [schemas],
  )
  async function chooseDatabase(t: Tab, database: string) {
    setTabs((a) =>
      a.map((row) =>
        row.id === t.id
          ? {
              ...row,
              profile: { ...row.profile, database },
              object: undefined,
              name: row.object ? nextQueryName() : row.name,
            }
          : row,
      ),
    )
    if (database) await loadSchema(t.profile.id, database).catch((e) => notify(message(e), true))
  }
  async function refresh(id: string, database?: string) {
    try {
      if (database && profiles.some((p) => p.id === id && p.kind === 'mysql')) {
        await loadSchema(id, database, true)
        return
      }
      const list = await pier.objects(id)
      catalog((prev) => ({ ...prev, [id]: list }))
      const schemas = list.filter((o) => o.type === 'database')
      // A connection refresh needn't wait for every expanded schema.
      for (const o of schemas) {
        if (
          o.active ||
          objects[schemaKey(id, o.name)] ||
          tabs.some((t) => t.profile.id === id && t.profile.database === o.name)
        )
          void loadSchema(id, o.name, true).catch((e) =>
            notify('无法读取 ' + o.name + ' · ' + message(e), true),
          )
      }
    } catch (e) {
      notify('读取对象失败 · ' + message(e), true)
    }
  }
  async function ensure(profile: Profile, pw?: string, sshPassword?: string) {
    const { id } = profile
    if (online.includes(id)) return
    spin((a) => [...a, id])
    try {
      await pier.connect(id, pw, sshPassword)
      update((a) => [...new Set([...a, id])])
      if (profile.kind !== 'ssh') await refresh(id)
    } finally {
      spin((a) => a.filter((k) => k !== id))
    }
  }
  const tabsRef = useRef<Tab[]>(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active
  function nextQueryName() {
    const used = new Set(tabsRef.current.map((t) => t.name))
    let number = 1
    while (used.has('查询 ' + number)) number++
    return '查询 ' + number
  }
  function nextSshName(profile: Profile) {
    const used = new Set(
      tabsRef.current
        .filter((t) => !t.detached && t.profile.id === profile.id)
        .map((t) => t.name),
    )
    if (!used.has(profile.name)) return profile.name
    let number = 2
    while (used.has(`${profile.name} (${number})`)) number++
    return `${profile.name} (${number})`
  }
  function append(
    profile: Profile,
    obj?: DbObject,
    fresh = false,
    request?: TableRequest,
    query = false,
    field?: string,
  ) {
    const ssh = profile.kind === 'ssh'
    const sample = profile.id === sampleIds[0] && !fresh && !obj
    const name = ssh
      ? nextSshName(profile)
      : obj
        ? (profile.kind === 'mysql' ? profile.database + '.' : '') + obj.name
        : sample
          ? '订单查询.sql'
          : fresh
            ? nextQueryName()
            : profile.name
    const tab: Tab = {
      id: crypto.randomUUID(),
      profile,
      pageSize: query ? prefs.defaults.limit : undefined,
      name: query ? name + '.sql' : name,
      request,
      objectType: query ? undefined : obj?.type,
      object: obj?.name ?? (sample ? 'orders' : undefined),
      code: fresh ? '' : obj ? inspect(profile, obj, prefs.defaults, field) : initial(profile),
      auto: !fresh && !ssh,
    }
    setTabs((a) => [...a, tab])
    select(tab.id)
    return tab.id
  }
  const lastSingleOpen = useRef<{ key: string; tabId: string; at: number } | undefined>(undefined)
  async function openNewTerminal(profile: Profile) {
    if (profile.kind !== 'ssh' || busy.includes(profile.id)) return
    const gate = gatewayFor(profile, profiles)
    if (!online.includes(profile.id) && (!profile.saved || (gate && !gate.saved)))
      return open({ type: 'login', p: profile })
    try {
      await ensure(profile)
      append(profile, undefined, true)
    } catch (e) {
      notify(message(e), true)
    }
  }
  async function reconnectSsh(tab: Tab): Promise<'ok' | 'prompt' | string> {
    const latest = profiles.find((x) => x.id === tab.profile.id) ?? tab.profile
    if (busy.includes(latest.id)) return '正在连接中'
    if (!online.includes(latest.id) && !latest.saved) {
      open({ type: 'login', p: latest, reconnectTabId: tab.id })
      return 'prompt'
    }
    try {
      await ensure(latest)
      setTabs((list) =>
        list.map((t) =>
          t.id === tab.id
            ? { ...t, profile: latest, disconnected: undefined, reconnectSeq: (t.reconnectSeq ?? 0) + 1 }
            : t,
        ),
      )
      return 'ok'
    } catch (e) {
      const msg = message(e)
      notify(msg, true)
      return msg
    }
  }
  async function connect(
    profile: Profile,
    obj?: DbObject,
    query = false,
    request?: TableRequest,
    field?: string,
  ) {
    if (busy.includes(profile.id)) return
    const objKey = obj ? `${profile.id}::${profile.database}::${obj.name}` : ''
    if (query && objKey && lastSingleOpen.current?.key === objKey && Date.now() - lastSingleOpen.current.at < 450) {
      const transientId = lastSingleOpen.current.tabId
      lastSingleOpen.current = undefined
      setTabs((list) => list.filter((t) => t.id !== transientId))
    }
    const existing =
      !query &&
      tabs.find(
        (t) =>
          !t.detached &&
          t.profile.id === profile.id &&
          (!obj || (t.objectType && obj.name === t.object && t.profile.database === profile.database)),
      )
    if (existing) {
      lastSingleOpen.current = undefined
      if (request) setTabs((list) => list.map((t) => (t.id === existing.id ? { ...t, request } : t)))
      select(existing.id)
      if (existing.profile.kind === 'ssh' && existing.disconnected) void reconnectSsh(existing)
      return
    }
    const gate = gatewayFor(profile, profiles)
    if (
      !online.includes(profile.id) &&
      profile.kind !== 'sqlite' &&
      (!profile.saved || (gate && !gate.saved) || (profile.sshTunnel && !profile.sshTunnel.saved))
    )
      return open({ type: 'login', p: profile })
    try {
      await ensure(profile)
      if (query && obj && profile.kind === 'mysql') obj = await readColumns(profile, obj.name)
      const createdId = append(profile, obj, false, request, query, field)
      if (!query && objKey && !request) {
        lastSingleOpen.current = { key: objKey, tabId: createdId, at: Date.now() }
      } else {
        lastSingleOpen.current = undefined
      }
    } catch (e) {
      notify(message(e), true)
    }
  }
  function clear(id: string, interrupted = false, reason?: string, keepDrafts = interrupted) {
    schemas.clear(id)
    setLostMysql((list) => list.filter((key) => key !== id))
    update((a) => a.filter((k) => k !== id))
    catalog((a) => {
      const next = { ...a }
      delete next[id]
      for (const key of Object.keys(next)) if (key.startsWith(id + '::')) delete next[key]
      return next
    })
    setTabs((a) => resolveDisconnectTabs(a, id, { interrupted, reason, keepDrafts }))
  }
  async function disconnect(id: string, keepDrafts = false) {
    await pier.disconnect(id)
    clear(id, false, undefined, keepDrafts)
  }
  async function closeShell(tab: Tab) {
    await pier.closeShell(tab.profile.id, tab.id).catch(() => {})
  }
  function closeTab(t: Tab, discard = false) {
    if ((t.dirty || t.running) && !discard) {
      select(t.id)
      return setClosing(t.id)
    }
    setClosing('')
    if (t.profile.kind === 'ssh') {
      if (!online.includes(t.profile.id)) {
        removeTabs([t])
        return
      }
      const hasOther = tabs.some((o) => o.id !== t.id && !o.detached && o.profile.id === t.profile.id)
      if (!hasOther) {
        if (t.disconnected) {
          void disconnect(t.profile.id)
          return
        }
        return open({ type: 'disconnect', p: t.profile })
      }
      if (!t.disconnected) void closeShell(t)
      removeTabs([t])
      return
    }
    removeTabs([t])
  }
  function removeTabs(removed: Tab[]) {
    const ids = new Set(removed.map((t) => t.id))
    const currentActive = activeRef.current
    if (ids.has(currentActive)) {
      const list = tabsRef.current
      const i = list.findIndex((tab) => tab.id === currentActive)
      const remaining = [...list.slice(i + 1), ...list.slice(0, i).reverse()]
      select(remaining.find((t) => !ids.has(t.id))?.id || '')
    }
    setTabs((a) => a.filter((t) => !ids.has(t.id)))
  }
  function togglePin(target: Tab) {
    setTabs((list) => {
      const rest = list.filter((item) => item.id !== target.id)
      if (!target.pinned) return [{ ...target, pinned: true }, ...rest]
      const unpinned = { ...target, pinned: false }
      const pinnedCount = rest.filter((item) => item.pinned).length
      return [...rest.slice(0, pinnedCount), unpinned, ...rest.slice(pinnedCount)]
    })
  }
  function tabMenu(e: React.MouseEvent, t?: Tab) {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, id: t?.id })
  }
  function add(kind: Kind = 'ssh', group = '我的连接') {
    open({ type: 'edit', p: { ...blank(kind), group } })
  }
  const edit = (p: Profile) => open({ type: 'edit', p })
  function newQuery() {
    if (p && p.kind === 'ssh' && !current?.detached) void openNewTerminal(p)
    else if (p && p.kind !== 'ssh' && !current?.detached) append(p, undefined, true)
    else add()
  }
  useEffect(() => {
    reload()
      .then((list) => {
        const demo = list.find((item) => item.id === sampleIds[0])
        if (demo) return connect(demo)
      })
      .catch((e) => notify(message(e), true))
    return pier.onShell((e) => {
      if (e.mysqlOnline !== undefined) {
        setLostMysql((list) =>
          e.mysqlOnline ? list.filter((id) => id !== e.id) : [...new Set([...list, e.id])],
        )
        if (e.mysqlOnline) {
          schemas.expire(e.id)
          const name = tabsRef.current.find((t) => t.profile.id === e.id)?.profile.name ?? 'MySQL'
          notify(name + ' 已重连，会话变量和临时表已重置')
        }
      } else if (e.closed) {
        clear(e.id, true, e.closed)
        notify(e.closed, true)
      } else if (e.shellClosed && e.termId) {
        const reason = e.shellClosed
        setTabs((list) =>
          list.map((t) =>
            t.id === e.termId && t.profile.kind === 'ssh' && !t.detached
              ? { ...t, disconnected: reason }
              : t,
          ),
        )
        const exited = tabsRef.current.find((t) => t.id === e.termId)
        notify((exited ? '终端「' + exited.name + '」' : '终端') + reason + ' · 按 Enter 重新连接')
      }
    })
  }, [])
  useEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return
      const key = e.key.toLowerCase()
      if (key === ',') {
        e.preventDefault()
        configure(true)
        return
      }
      if (key === 'tab' && tabs.length) {
        e.preventDefault()
        const ids = ['', ...tabs.map((t) => t.id)]
        select(ids[(ids.indexOf(active) + (e.shiftKey ? -1 : 1) + ids.length) % ids.length])
        return
      }
      if (p?.kind === 'ssh' && !e.shiftKey) return
      if (key === 'n') add()
      else if (key === 't') newQuery()
      else if (key === 'w' && current) closeTab(current)
      else if (key === 'b') toggle(!side)
      else if (key === 'r') pier.window('reload')
      else if (key === 'i' && e.shiftKey) pier.window('inspect')
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', shortcuts)
    return () => document.removeEventListener('keydown', shortcuts)
  })
  async function finish(profile: Profile, go: boolean, password?: string, sshPassword?: string) {
    const reconnectTabId = dialog?.reconnectTabId
    await reload()
    if (go) {
      await ensure(profile, password, sshPassword)
      if (reconnectTabId) {
        setTabs((list) =>
          list.map((t) =>
            t.id === reconnectTabId
              ? { ...t, profile, disconnected: undefined, reconnectSeq: (t.reconnectSeq ?? 0) + 1 }
              : t,
          ),
        )
        select(reconnectTabId)
      } else {
        append(profile)
      }
    } else notify('连接已保存')
    open(undefined)
  }
  function home() {
    return (
      <section className="home">
        <h1>连接工作台</h1>
        <p>选择服务类型，或打开已有连接。</p>
        <div className="launchers">
          {(Object.keys(engines) as Kind[]).map((kind) => (
            <button key={kind} onClick={() => add(kind)}>
              <Engine kind={kind} size={23} />
              <b>{engines[kind].label}</b>
              <span>{engines[kind].hint}</span>
              <ArrowUpRight />
            </button>
          ))}
        </div>
        <h2>
          全部连接 <small>{profiles.length}</small>
        </h2>
        {profiles.map((a) => {
          const on = online.includes(a.id)
          return (
            <div className="profile-card" key={a.id}>
              <button className="open-profile" onClick={() => connect(a)}>
                <Engine kind={a.kind} size={18} />
                {a.name}
              </button>
              <span>
                {engines[a.kind].label}
                {a.sshId || a.sshTunnel ? ' · SSH' : ''}
              </span>
              <span className="grow">{a.kind === 'sqlite' ? a.database : a.host + ':' + a.port}</span>
              {on ? (
                <>
                  {a.kind === 'ssh' && (
                    <button onClick={() => void openNewTerminal(a)}>
                      <SquareTerminal />
                      新开终端
                    </button>
                  )}
                  <button onClick={() => open({ type: 'disconnect', p: a })}>
                    <Power />
                    断开连接
                  </button>
                  <button className="icon" title="删除" onClick={() => open({ type: 'delete', p: a })}>
                    <Trash2 />
                  </button>
                </>
              ) : (
                <>
                  {!sampleIds.includes(a.id) && (
                    <button className="icon" title="编辑" onClick={() => edit(a)}>
                      <Settings2 />
                    </button>
                  )}
                  <button className="icon" title="删除" onClick={() => open({ type: 'delete', p: a })}>
                    <Trash2 />
                  </button>
                  <button onClick={() => connect(a)}>
                    <PlugZap />
                    连接
                  </button>
                </>
              )}
            </div>
          )
        })}
      </section>
    )
  }
  return (
    <div
      data-theme={prefs.theme.id}
      data-density={prefs.density}
      style={prefs.style}
      className={'app' + (light ? ' light' : '') + (!side ? ' collapsed' : '') + (wrap ? ' wrap-tabs' : '')}
    >
      <header className="titlebar">
        <div className="brand">
          <Mark />
          QueryPier
          <div className="grow" />
          <button title="切换侧栏 (Ctrl+B)" className="icon" onClick={() => toggle(!side)}>
            <PanelLeft />
          </button>
        </div>
        <TabStrip
          tabs={tabs}
          active={active}
          select={select}
          wrap={wrap}
          toggle={changeLayout}
          tools={
            <>
              <button
                className="icon"
                title={
                  p && p.kind === 'ssh' && !current?.detached
                    ? '新开终端窗口'
                    : p && p.kind !== 'ssh' && !current?.detached
                      ? '新建查询 (Ctrl+T)'
                      : '新建连接'
                }
                onClick={newQuery}
              >
                <Plus />
              </button>
              <div className="grow drag" />
              <button className="icon" title="切换主题" onClick={prefs.switchTheme}>
                {light ? <Moon /> : <Sun />}
              </button>
              <button
                className={'icon' + (updateAvailable ? ' has-update-dot' : '')}
                title={updateAvailable ? '设置 (Ctrl+,) · 发现新版本' : '设置 (Ctrl+,)'}
                aria-label="设置"
                onClick={() => configure(true)}
              >
                <Gear />
              </button>
              <div className="controls">
                <button aria-label="最小化" onClick={() => pier.window('minimize')}>
                  <Minus />
                </button>
                <button aria-label="最大化" onClick={() => pier.window('maximize')}>
                  <Square size={13} />
                </button>
                <button aria-label="退出" onClick={() => pier.window('close')}>
                  <X />
                </button>
              </div>
            </>
          }
        >
          <button
            onContextMenu={(e) => tabMenu(e)}
            className={'tab home-tab ' + (!current ? 'active' : '')}
            onClick={() => select('')}
          >
            <LayoutGrid />
            工作台
          </button>
          {tabs.map((t) => (
            <div
              className={'tab' + (t === current ? ' active' : '') + (t.pinned ? ' pinned' : '')}
              key={t.id}
              onContextMenu={(e) => tabMenu(e, t)}
              onAuxClick={(e) => {
                if (e.button === 1 && !t.pinned) {
                  e.preventDefault()
                  closeTab(t)
                }
              }}
            >
              <button title={t.profile.name + ' · ' + t.name} onClick={() => select(t.id)}>
                {t.pinned && <Pin size={12} className="tab-pin" />}
                {t.profile.kind === 'ssh' ? (
                  <SquareTerminal />
                ) : isSql(t.profile) && t.objectType ? (
                  <Table2 />
                ) : isSql(t.profile) ? (
                  <FileCode2 />
                ) : (
                  <Engine kind={t.profile.kind} />
                )}
                <span>
                  {t.detached
                    ? '离线 · '
                    : t.disconnected
                      ? '已断开 · '
                      : lostMysql.includes(t.profile.id)
                        ? '待重连 · '
                        : ''}
                  {t.name}
                </span>
                {t.dirty && <i className="dirty" title="未保存" />}
              </button>
              <button title="关闭标签" onClick={() => closeTab(t)}>
                <X size={13} />
              </button>
            </div>
          ))}
        </TabStrip>
      </header>
      {side && (
        <Sidebar
          readColumns={readColumns}
          resize={prefs.leftHandle}
          action={act}
          defaults={prefs.defaults}
          profiles={profiles}
          online={online}
          lostMysql={lostMysql}
          objects={objects}
          current={current}
          busy={busy}
          loadSchema={loadSchema}
          openSchema={(profile, manual) => {
            if (manual) {
              if (profile.kind === 'mysql' && profile.database)
                void loadSchema(profile.id, profile.database).catch((e) => notify(message(e), true))
              append(profile, undefined, true)
              return
            }
            if (
              current &&
              current.profile.kind === 'mysql' &&
              current.profile.id === profile.id &&
              !current.profile.database &&
              !current.dirty &&
              !current.detached
            )
              setTabs((a) => a.map((t) => (t.id === current.id ? { ...t, profile } : t)))
          }}
          paths={groupPaths}
          reload={reload}
          notify={notify}
          remove={(p) => open({ type: 'delete', p })}
          add={(path) => add('ssh', path)}
          edit={edit}
          openNewTerminal={(profile) => void openNewTerminal(profile)}
          connect={connect}
          disconnect={(id) => open({ type: 'disconnect', p: profiles.find((t) => t.id === id)! })}
          refresh={refresh}
        />
      )}
      <RemoteEditorProvider>
        <main>
          {!current && home()}
          {tabs.map((t) => (
            <section className="page" key={t.id} hidden={t !== current}>
              <div className="page-body">
                {t.profile.kind === 'ssh' ? (
                  <Terminal
                    tabId={t.id}
                    appearance={prefs.theme.id}
                    density={prefs.density}
                    defaultFontSize={prefs.fonts.terminal}
                    sessions={tabs
                      .filter((tab) => tab.profile.kind === 'ssh' && !tab.detached && !tab.disconnected)
                      .map((tab) => ({
                        targetId: tab.profile.id + '::' + tab.id,
                        name: tab.name,
                        user: tab.profile.user,
                        host: tab.profile.host,
                        port: tab.profile.port,
                      }))}
                    profile={t.profile}
                    active={t === current}
                    disconnected={t.disconnected}
                    reconnectSeq={t.reconnectSeq}
                    onReconnect={() => reconnectSsh(t)}
                    onNewTerminal={() => void openNewTerminal(t.profile)}
                    notify={notify}
                  />
                ) : isSql(t.profile) && t.objectType && t.object ? (
                  <TableBrowser
                    remember={(object) => schemas.update(t.profile, object)}
                    defaults={prefs.defaults}
                    request={t.request}
                    revision={t.revision}
                    key={t.id}
                    profile={t.profile}
                    table={t.object}
                    objects={objectList(objects, t.profile) || []}
                    profiles={profiles}
                    notify={notify}
                    refresh={refresh}
                    ensure={ensure}
                    online={online}
                    query={() => {
                      const obj = objectList(objects, t.profile)?.find((o) => o.name === t.object)
                      if (obj) void connect(t.profile, obj, true)
                    }}
                  />
                ) : (
                  <Workbench
                    editorAppearance={prefs.fonts.editor + ':' + prefs.density}
                    newQuery={() => append(t.profile, undefined, true)}
                    switchProfile={(profile) =>
                      setTabs((rows) =>
                        rows.map((item) =>
                          item.id === t.id
                            ? {
                                ...item,
                                profile,
                                object: undefined,
                                name: item.name.startsWith('查询 ') ? item.name : nextQueryName(),
                                auto: false,
                              }
                            : item,
                        ),
                      )
                    }
                    schemas={objects[t.profile.id] || []}
                    chooseDatabase={(db) => void chooseDatabase(t, db)}
                    savers={savers.current}
                    closing={closing === t.id}
                    finishClose={(confirmed) => (confirmed ? closeTab(t, true) : setClosing(''))}
                    markDirty={(value) =>
                      setTabs((a) => a.map((tab) => (tab.id === t.id ? { ...tab, dirty: value } : tab)))
                    }
                    markRunning={(value) =>
                      setTabs((a) => a.map((tab) => (tab.id === t.id ? { ...tab, running: value } : tab)))
                    }
                    openScript={(code) => {
                      const copy: Tab = {
                        id: crypto.randomUUID(),
                        name: nextQueryName(),
                        profile: t.profile,
                        code,
                        detached: t.detached,
                      }
                      setTabs((a) => [...a, copy])
                      select(copy.id)
                    }}
                    openTable={(o) => connect(t.profile, o)}
                    tab={t}
                    active={t === current}
                    profiles={profiles}
                    objects={objectList(objects, t.profile) || []}
                    notify={notify}
                    refresh={refresh}
                    ensure={ensure}
                    online={online}
                  />
                )}
              </div>
              <Inspector
                readColumns={readColumns}
                refreshObjects={refresh}
                resize={prefs.rightHandle}
                tab={t}
                active={t === current}
                objects={objectList(objects, t.profile)}
                notify={notify}
              />
            </section>
          ))}
        </main>
      </RemoteEditorProvider>
      <div className="status">
        <span>
          <i />
          {online.filter((id) => !lostMysql.includes(id)).length} 个连接
        </span>
        {p && (
          <>
            <span>
              <Engine kind={p.kind} size={13} />
              {p.name}
            </span>
            <span>
              {p.kind === 'sqlite' ? (
                <>
                  <HardDrive />
                  本地 SQLite
                </>
              ) : (
                <>
                  {(effectiveSslMode(p) !== 'disabled' || p.kind === 'ssh') && <ShieldCheck />}
                  {p.host}:{p.port}
                </>
              )}
            </span>
            {current?.detached ? (
              <span>离线草稿</span>
            ) : current?.disconnected ? (
              <span>已断开</span>
            ) : lostMysql.includes(p.id) ? (
              <span>MySQL 已断开，执行时自动重连</span>
            ) : (
              gatewayLabel(p, profiles) && (
                <span className="route-on">
                  <Route />经 {gatewayLabel(p, profiles)} 连接
                </span>
              )
            )}
          </>
        )}
        <div className="grow" />
        <span>UTF-8</span>
        <button
          className={
            'status-update' +
            (updater.state.status === 'downloaded'
              ? ' ok'
              : updater.state.status === 'available' || updater.state.status === 'downloading'
                ? ' accent'
                : '')
          }
          title="检查软件更新"
          onClick={() => setShowUpdate(true)}
        >
          {updater.state.status === 'available' && updater.state.latestVersion ? (
            <>
              <i />
              新版本 v{updater.state.latestVersion}
            </>
          ) : updater.state.status === 'downloading' ? (
            <>下载更新 {updater.state.percent}%</>
          ) : updater.state.status === 'downloaded' && updater.state.latestVersion ? (
            <>
              <i />
              重启更新 v{updater.state.latestVersion}
            </>
          ) : updater.state.status === 'checking' ? (
            <>正在检查更新…</>
          ) : (
            <>QueryPier {import.meta.env.APP_VERSION}</>
          )}
        </button>
      </div>
      {dialog &&
        (['edit', 'login'].includes(dialog.type) ? (
          <Connection
            profiles={profiles}
            groupPaths={groupPaths}
            initial={dialog.p}
            login={dialog.type === 'login'}
            finish={finish}
            close={() => open(undefined)}
          />
        ) : (
          <ConnectionActionModal
            type={dialog.type === 'delete' ? 'delete' : 'disconnect'}
            profile={dialog.p}
            isOnline={online.includes(dialog.p.id)}
            unsaved={tabs.filter((t) => !t.detached && t.profile.id === dialog.p.id && t.dirty)}
            savers={savers.current}
            onProceed={async (keepDrafts) => {
              if (dialog.type === 'delete') {
                if (online.includes(dialog.p.id)) await disconnect(dialog.p.id, keepDrafts)
                else clear(dialog.p.id, false, undefined, keepDrafts)
                await pier.remove(dialog.p.id)
                await reload()
              } else {
                await disconnect(dialog.p.id, keepDrafts)
              }
            }}
            close={() => open(undefined)}
          />
        ))}
      <TabActions
        wrap={wrap}
        toggle={changeLayout}
        tabs={tabs}
        menu={menu}
        hide={() => setMenu(undefined)}
        savers={savers.current}
        closeTab={closeTab}
        removeTabs={removeTabs}
        disconnect={disconnect}
        closeShell={closeShell}
        openNewTerminal={(profile) => void openNewTerminal(profile)}
        togglePin={togglePin}
      />
      {settings && <Settings prefs={prefs} updater={updater} close={() => configure(false)} />}
      {showUpdate && <UpdateDialog updater={updater} close={() => setShowUpdate(false)} />}
      {operation && (
        <ObjectDialog
          action={operation}
          close={() => act(undefined)}
          notify={notify}
          changed={async (profile, name, created) => {
            const matches = (t: Tab) =>
              t.profile.id === profile.id &&
              t.profile.database === profile.database &&
              t.object === name &&
              !!t.objectType
            setTabs((list) => list.map((t) => (matches(t) ? { ...t, revision: (t.revision ?? 0) + 1 } : t)))
            if (profile.kind === 'mysql')
              await loadSchema(profile.id, profile.database, true).catch((e) => notify(message(e), true))
            else await refresh(profile.id)
            if (created) void connect(profile, { name, type: 'table' }, false, { view: '字段' })
          }}
        />
      )}
      {notice && (
        <button className={'toast ' + (notice.error ? 'error' : '')} onClick={() => toast(undefined)}>
          {notice.error ? <AlertCircle /> : <CheckCircle2 />}
          {notice.text}
          <X size={13} />
        </button>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
