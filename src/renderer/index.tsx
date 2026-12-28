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
} from 'lucide-react'
import { sampleIds } from '../shared/api'
import type { Profile, DbObject, Kind } from '../shared/types'
import { Inspector } from './Inspector'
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
  type Tab,
  type Objects,
} from './model'
import './style.css'
import './dialog.css'
import './features.css'
import { TabStrip } from './TabStrip'
import { TabActions, type TabAction } from './TabActions'
import './menus.css'

const pier = window.pier
function Mark() {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
      <path d="M3 10 16 3l13 7v12l-13 7-13-7Z" stroke="#aea1ff" strokeWidth="2.4" strokeLinejoin="round" />
      <path
        d="m9 12 5 4-5 4M17 20h6"
        stroke="#aea1ff"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function App() {
  const [light, theme] = useState(localStorage.theme === 'light')
  const [wrap, wrapTabs] = useState(localStorage.tabLayout === 'wrap')
  function changeLayout() {
    localStorage.tabLayout = wrap ? 'single' : 'wrap'
    wrapTabs(!wrap)
  }
  const [side, toggle] = useState(true)
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [online, update] = useState<string[]>([])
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
  const [dialog, open] = useState<{ p: Profile; type: 'edit' | 'login' | 'delete' | 'disconnect' }>()
  const [notice, toast] = useState<{ text: string; error?: boolean }>()
  const timer = useRef<number>(0)
  const current = tabs.find((t) => t.id === active)
  const p = current?.profile
  const notify = useCallback((text: string, error = false) => {
    toast({ text, error })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => toast(undefined), error ? 7500 : 3500)
  }, [])
  async function reload() {
    const [list, paths] = await Promise.all([pier.profiles(), pier.groups()])
    setGroups(paths)
    setProfiles(list)
    return list
  }
  async function loadSchema(id: string, database: string) {
    const key = schemaKey(id, database)
    const list = await pier.objects({ id, database })
    catalog((old) => ({ ...old, [key]: list }))
  }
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
    if (!objects[schemaKey(t.profile.id, database)])
      await loadSchema(t.profile.id, database).catch((e) => notify(message(e), true))
  }
  async function refresh(id: string) {
    try {
      const list = await pier.objects(id)
      catalog((prev) => ({ ...prev, [id]: list }))
      const schemas = list.filter((o) => o.type === 'database')
      for (const o of schemas) {
        if (
          o.active ||
          objects[schemaKey(id, o.name)] ||
          tabs.some((t) => t.profile.id === id && t.profile.database === o.name)
        )
          await loadSchema(id, o.name).catch((e) => notify('无法读取 ' + o.name + ' · ' + message(e), true))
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
  function nextQueryName() {
    const used = new Set(tabs.map((t) => t.name))
    let number = 1
    while (used.has('查询 ' + number)) number++
    return '查询 ' + number
  }
  function append(profile: Profile, obj?: DbObject, fresh = false) {
    const ssh = profile.kind === 'ssh'
    const sample = profile.id === sampleIds[0] && !fresh && !obj
    const name = ssh
      ? profile.name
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
      name,
      objectType: obj?.type,
      object: obj?.name ?? (sample ? 'orders' : undefined),
      code: fresh ? '' : obj ? inspect(profile, obj) : initial(profile),
      auto: !fresh && !ssh,
    }
    setTabs((a) => [...a, tab])
    select(tab.id)
  }
  async function connect(profile: Profile, obj?: DbObject) {
    if (busy.includes(profile.id)) return
    const existing = tabs.find(
      (t) =>
        !t.detached &&
        t.profile.id === profile.id &&
        (!obj || (t.objectType && obj.name === t.object && t.profile.database === profile.database)),
    )
    if (existing) return select(existing.id)
    const gate = gatewayFor(profile, profiles)
    if (
      !online.includes(profile.id) &&
      profile.kind !== 'sqlite' &&
      (!profile.saved || (gate && !gate.saved))
    )
      return open({ type: 'login', p: profile })
    try {
      await ensure(profile)
      append(profile, obj)
    } catch (e) {
      notify(message(e), true)
    }
  }
  function clear(id: string, interrupted = false) {
    update((a) => a.filter((k) => k !== id))
    catalog((a) => {
      const next = { ...a }
      delete next[id]
      for (const key of Object.keys(next)) if (key.startsWith(id + '::')) delete next[key]
      return next
    })
    setTabs((a) =>
      a.flatMap((t) => {
        if (t.profile.id !== id || t.detached) return [t]
        if (interrupted && t.dirty) return [{ ...t, detached: true, auto: false }]
        return []
      }),
    )
  }
  async function disconnect(id: string) {
    await pier.disconnect(id)
    clear(id)
  }
  function closeTab(t: Tab, discard = false) {
    if (t.dirty && !discard) {
      select(t.id)
      return setClosing(t.id)
    }
    setClosing('')
    if (t.profile.kind === 'ssh') return open({ type: 'disconnect', p: t.profile })
    removeTabs([t])
  }
  function removeTabs(removed: Tab[]) {
    const ids = new Set(removed.map((t) => t.id))
    if (ids.has(active)) {
      const i = tabs.findIndex((tab) => tab.id === active)
      const remaining = [...tabs.slice(i + 1), ...tabs.slice(0, i).reverse()]
      select(remaining.find((t) => !ids.has(t.id))?.id || '')
    }
    setTabs((a) => a.filter((t) => !ids.has(t.id)))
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
    if (p && p.kind !== 'ssh' && !current?.detached) append(p, undefined, true)
    else add()
  }
  useEffect(() => {
    reload()
      .then((list) => connect(list[0]))
      .catch((e) => notify(message(e), true))
    return pier.onShell((e) => {
      if (e.closed) {
        clear(e.id, true)
        notify(e.closed, true)
      }
    })
  }, [])
  useEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return
      const key = e.key.toLowerCase()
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
    await reload()
    if (go) {
      await ensure(profile, password, sshPassword)
      append(profile)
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
                {a.sshId ? ' · SSH' : ''}
              </span>
              <span className="grow">{a.kind === 'sqlite' ? a.database : a.host + ':' + a.port}</span>
              {on ? (
                <button onClick={() => open({ type: 'disconnect', p: a })}>
                  <Power />
                  断开连接
                </button>
              ) : (
                <>
                  {!sampleIds.includes(a.id) && (
                    <>
                      <button className="icon" title="编辑" onClick={() => edit(a)}>
                        <Settings2 />
                      </button>
                      <button className="icon" title="删除" onClick={() => open({ type: 'delete', p: a })}>
                        <Trash2 />
                      </button>
                    </>
                  )}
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
        <TabStrip tabs={tabs} active={active} select={select} wrap={wrap} toggle={changeLayout}>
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
              className={'tab ' + (t === current ? 'active' : '')}
              key={t.id}
              onContextMenu={(e) => tabMenu(e, t)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  closeTab(t)
                }
              }}
            >
              <button title={t.profile.name + ' · ' + t.name} onClick={() => select(t.id)}>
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
                  {t.detached ? '离线 · ' : ''}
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
        <button
          className="icon"
          title={p && p.kind !== 'ssh' && !current?.detached ? '新建查询 (Ctrl+T)' : '新建连接'}
          onClick={newQuery}
        >
          <Plus />
        </button>
        <div className="grow drag" />
        <button
          className="icon"
          title="切换主题"
          onClick={() => {
            localStorage.theme = light ? 'dark' : 'light'
            theme(!light)
          }}
        >
          {light ? <Moon /> : <Sun />}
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
      </header>
      {side && (
        <Sidebar
          profiles={profiles}
          online={online}
          objects={objects}
          current={current}
          busy={busy}
          loadSchema={loadSchema}
          openSchema={(profile, manual) => {
            if (manual) {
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
          connect={connect}
          disconnect={(id) => open({ type: 'disconnect', p: profiles.find((t) => t.id === id)! })}
          refresh={refresh}
        />
      )}
      <main>
        {!current && home()}
        {tabs.map((t) => (
          <section className="page" key={t.id} hidden={t !== current}>
            <div className="page-body">
              {t.profile.kind === 'ssh' ? (
                <Terminal
                  sessions={tabs.filter((tab) => tab.profile.kind === 'ssh').map((tab) => tab.profile)}
                  profile={t.profile}
                  active={t === current}
                  notify={notify}
                />
              ) : isSql(t.profile) && t.objectType && t.object ? (
                <TableBrowser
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
                    if (obj) {
                      const copy = {
                        ...t,
                        id: crypto.randomUUID(),
                        name: t.name + '.sql',
                        objectType: undefined,
                        code: inspect(t.profile, obj),
                      }
                      setTabs((a) => [...a, copy])
                      select(copy.id)
                    }
                  }}
                />
              ) : (
                <Workbench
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
              tab={t}
              active={t === current}
              objects={objectList(objects, t.profile)}
              notify={notify}
            />
          </section>
        ))}
      </main>
      <div className="status">
        <span>
          <i />
          {online.length} 个连接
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
                  {(p.tls || p.kind === 'ssh') && <ShieldCheck />}
                  {p.host}:{p.port}
                </>
              )}
            </span>
            {current?.detached ? (
              <span>离线草稿</span>
            ) : (
              p.sshId && (
                <span className="route-on">
                  <Route />经 {gatewayFor(p, profiles)?.name} 连接
                </span>
              )
            )}
          </>
        )}
        <div className="grow" />
        <span>UTF-8</span>
        <span>QueryPier {import.meta.env.APP_VERSION}</span>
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
          <Modal
            title={dialog.type === 'delete' ? '删除连接' : '断开连接'}
            close={() => open(undefined)}
            small
          >
            <p>
              {dialog.type === 'delete'
                ? '删除「' + dialog.p.name + '」的本地连接配置？数据库文件和远端数据会保留。'
                : '断开「' + dialog.p.name + '」并关闭相关标签？未保存的编辑内容会丢失。'}
            </p>
            <footer>
              <div className="grow" />
              <button onClick={() => open(undefined)}>取消</button>
              <button
                className="primary"
                onClick={async () => {
                  try {
                    if (dialog.type === 'delete') {
                      await pier.remove(dialog.p.id)
                      await reload()
                    } else await disconnect(dialog.p.id)
                  } catch (e) {
                    notify(message(e), true)
                  }
                  open(undefined)
                }}
              >
                <Check />
                确认
              </button>
            </footer>
          </Modal>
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
      />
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
