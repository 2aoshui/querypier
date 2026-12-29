import { RemoteEditorContext } from './RemoteEditor'
import { useContext, useState, useEffect, useRef, type MouseEvent } from 'react'
import {
  Activity,
  Eye,
  Link2,
  Link2Off,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  House,
  Star,
  History,
  Copy,
  PanelLeft,
  FolderOpen,
  RefreshCw,
  Upload,
  Download,
  FolderPlus,
  Columns2,
  Search,
  Trash2,
  Pencil,
  SquareTerminal,
  Folder,
  Check,
  Monitor,
  X,
  LoaderCircle,
  MoreHorizontal,
} from 'lucide-react'
import type { RemoteFile, DirectoryListing, FileChange } from '../shared/types'
import { message, type Notify } from './model'
import { ContextMenu, type MenuState } from './ContextMenu'
import { Modal } from './Dialogs'
import { FolderTree, FileGrid, parent, child, type Branches } from './FileGrid'

interface Props {
  cwd: string
  active: boolean
  id: string
  termId: string
  open: boolean
  height: number
  toggle: () => void
  notify: Notify
  fill: (text: string) => void
}
type Operation = { dir: string; change: FileChange }
const dirs = (a: RemoteFile[]) => a.filter((f) => f.type === 'directory')

export function RemoteFiles({ cwd, active, id, termId, open, height, toggle, notify, fill }: Props) {
  const openFile = useContext(RemoteEditorContext)
  const [editing, setEditing] = useState(false)
  const [remote, setRemote] = useState<DirectoryListing>()
  const [home, saveHome] = useState('')
  const [follow, track] = useState(() => localStorage.getItem('ssh-follow-' + id) !== 'off')
  const lastPath = useRef('')
  const [entry, setEntry] = useState('')
  const path = remote?.path || ''
  const [branches, setTree] = useState<Branches>(new Map())
  const [expanded, expand] = useState(new Set<string>())
  const [loading, setLoading] = useState('')
  const [past, back] = useState<string[]>([])
  const [future, forward] = useState<string[]>([])
  const [recent, remember] = useState<string[]>([])
  const bookmarkKey = 'sftp-bookmarks-' + id
  const [stars, bookmark] = useState<string[]>(() => {
    try {
      const data = JSON.parse(localStorage.getItem(bookmarkKey) || '[]')
      return Array.isArray(data) ? data : []
    } catch {
      return []
    }
  })
  const [tree, showTree] = useState(true)
  const [local, setLocal] = useState<DirectoryListing>()
  const [rootId, setRootId] = useState('')
  const [parts, setParts] = useState<string[]>([])
  const [selected, select] = useState<string[]>([])
  const [picked, pick] = useState<string[]>([])
  const [filter, search] = useState('')
  const [finding, find] = useState(false)
  const [menu, setMenu] = useState<MenuState>()
  const [busy, wait] = useState('')
  const [failure, report] = useState('')
  const [errors, issues] = useState<string[]>([])
  const [operation, stage] = useState<Operation>()
  const still = useRef(false)
  const activeTask = useRef('')
  const dual = !!local
  function cache(dir: DirectoryListing) {
    setTree((last) => new Map(last).set(dir.path, dirs(dir.files)))
  }
  async function visit(target: string, move: 'open' | 'back' | 'forward' | 'reset' = 'open') {
    if (!target) return
    report('')
    wait('正在读取目录')
    try {
      const data = await window.pier.list(id, target)
      if (!still.current) return
      if (path && path !== data.path) {
        if (move === 'back') {
          back((a) => a.slice(0, -1))
          forward((a) => [...a, path])
        } else if (move === 'reset') {
          back([])
          forward([])
        } else {
          back((a) => [...a.slice(-48), path])
          forward((a) => (move === 'forward' ? a.slice(0, -1) : []))
        }
      }
      remember((a) => [data.path, ...a.filter((s) => s !== data.path)].slice(0, 18))
      if (target === '.') saveHome(data.path)
      setRemote(data)
      setEntry(data.path)
      select([])
      search('')
      cache(data)
      const chain = [data.path]
      while (chain[0] !== '/' && chain.length < 100) chain.unshift(parent(chain[0]))
      expand((a) => new Set([...a, ...chain]))
      if (!remote) {
        // Only the home directory and filesystem root are requested on first open.
        if (data.path !== '/')
          void window.pier
            .list(id, '/')
            .then(cache)
            .catch(() => {})
      }
    } catch (e) {
      if (!remote) report(message(e))
      else {
        notify(message(e), true)
        setEntry(path)
      }
    } finally {
      wait('')
    }
  }
  useEffect(() => {
    still.current = true
    const unsubscribe = window.pier.onShell((e) => {
      if (e.id !== id || !e.progress) return
      const targetTerm = e.progress.termId ?? e.termId
      if (targetTerm !== termId) return
      if (activeTask.current && e.progress.taskId !== activeTask.current) return
      if (e.progress.done) {
        if (!activeTask.current || activeTask.current === e.progress.taskId) wait('')
        return
      }
      wait(e.progress.current + ' / ' + e.progress.total + ' · ' + e.progress.name)
    })
    void visit('.')
    return () => {
      still.current = false
      unsubscribe()
    }
  }, [id, termId])
  useEffect(() => {
    if (!follow) {
      lastPath.current = ''
      return
    }
    if (!active || !open || !cwd || busy || operation || menu || editing || !home) return
    const target = cwd === '~' ? home : cwd.startsWith('~/') ? child(home, cwd.slice(2)) : cwd
    if (lastPath.current === target) return
    lastPath.current = target
    if (target !== path) void visit(target)
  }, [cwd, follow, active, open, home, busy, operation, menu, path, editing])
  async function fold(dir: string) {
    const close = expanded.has(dir)
    if (!close && !branches.has(dir)) {
      setLoading(dir)
      try {
        cache(await window.pier.list(id, dir))
      } catch (e) {
        notify(message(e), true)
        return
      } finally {
        setLoading('')
      }
    }
    expand((old) => {
      const next = new Set(old)
      if (close) next.delete(dir)
      else next.add(dir)
      return next
    })
  }
  async function readLocal(next?: string[]) {
    wait('正在打开本地目录')
    try {
      const data = await window.pier.localFiles(id, next, termId, next ? rootId : undefined)
      if (data) {
        setLocal(data)
        if (data.rootId) setRootId(data.rootId)
        setParts(next || [])
        pick([])
      }
    } catch (e) {
      notify(message(e), true)
    } finally {
      wait('')
    }
  }
  async function transfer(direction: 'up' | 'down', names: string[], dialog = false) {
    const upload = direction === 'up'
    const taskId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${termId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    activeTask.current = taskId
    wait(upload ? '正在上传' : '正在下载')
    try {
      const useDual = !dialog && dual
      const report = await window.pier.transfer(id, {
        direction,
        names,
        directory: path,
        local: useDual ? parts : undefined,
        rootId: useDual ? rootId : undefined,
        termId,
        taskId,
      })
      if (!report || !still.current) return
      if (report.saved.length) {
        notify(
          (upload ? '已上传 ' : '已下载 ') +
            (report.saved.length === 1 ? report.saved[0] : report.saved.length + ' 个文件'),
        )
        if (upload) {
          pick([])
          await visit(path)
        } else {
          select([])
          if (dual) await readLocal(parts)
        }
      }
      if (report.errors.length) issues(report.errors)
    } catch (e) {
      notify(message(e), true)
    } finally {
      if (activeTask.current === taskId) {
        activeTask.current = ''
        wait('')
      }
    }
  }
  function star(target: string) {
    const next = stars.includes(target) ? stars.filter((s) => s !== target) : [target, ...stars]
    localStorage.setItem(bookmarkKey, JSON.stringify(next))
    bookmark(next)
  }
  function menuAt(e: MouseEvent, items: MenuState['items'], title?: string) {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, items, title })
  }
  function paths(e: MouseEvent) {
    menuAt(e, [
      { label: '收藏目录', icon: Star, disabled: true, run: () => {} },
      ...stars.map((p) => ({ label: p, icon: Folder, run: () => visit(p) })),
      null,
      { label: '最近访问', icon: History, disabled: true, run: () => {} },
      ...recent.slice(0, 10).map((p) => ({ label: p, icon: Folder, run: () => visit(p) })),
    ])
  }
  function openText(name: string, mode: 'view' | 'edit' | 'tail') {
    setEditing(true)
    openFile({
      id,
      dir: path,
      name,
      mode,
      closed: () => setEditing(false),
      saved: () => {
        if (still.current) void visit(path)
      },
    })
  }
  function context(e: MouseEvent, dir: string, file?: RemoteFile) {
    e.preventDefault()
    e.stopPropagation()
    if (busy) return
    const full = file ? child(dir, file.name) : dir
    const folder = !file || file.type === 'directory'
    const target = folder ? full : dir
    const items: MenuState['items'] = []
    if (folder)
      items.push(
        { label: '打开目录', icon: FolderOpen, run: () => visit(full) },
        { label: stars.includes(full) ? '取消收藏' : '收藏目录', icon: Star, run: () => star(full) },
      )
    if (file?.type === 'file')
      items.push(
        { label: '查看文件', icon: Eye, hint: '双击', run: () => openText(file.name, 'view') },
        { label: '编辑文件', icon: Pencil, run: () => openText(file.name, 'edit') },
        { label: '实时追踪', icon: Activity, run: () => openText(file.name, 'tail') },
        null,
        { label: '下载文件', icon: Download, run: () => transfer('down', [file.name]) },
      )
    items.push(
      {
        label: '复制路径',
        icon: Copy,
        run: () =>
          navigator.clipboard
            .writeText(full)
            .then(() => notify('路径已复制'))
            .catch((e) => notify(message(e), true)),
      },
      {
        label: '填入切换目录指令',
        icon: SquareTerminal,
        run: () => {
          if (/[\x00-\x1f]/.test(target)) return notify('路径中包含控制字符', true)
          fill("cd -- '" + target.replaceAll("'", "'\\''") + "'")
        },
      },
      null,
      {
        label: '新建目录',
        icon: FolderPlus,
        run: () => stage({ dir: target, change: { op: 'mkdir', name: '' } }),
      },
    )
    if (file && file.type !== 'special')
      items.push(
        {
          label: '重命名',
          icon: Pencil,
          run: () => stage({ dir, change: { op: 'rename', file, name: file.name } }),
        },
        {
          label: '删除',
          icon: Trash2,
          danger: true,
          run: () => stage({ dir, change: { op: 'delete', file } }),
        },
      )
    menuAt(e, items, full)
  }
  async function apply(dir: string, change: FileChange) {
    wait('更新目录')
    try {
      await window.pier.changeFile(id, dir, change)
      let dest = path
      if (change.op !== 'mkdir') {
        const src = child(dir, change.file.name)
        if (path === src || path.startsWith(src + '/'))
          dest = change.op === 'delete' ? dir : child(dir, change.name) + path.slice(src.length)
        const adjust = (p: string) =>
          p === src || p.startsWith(src + '/')
            ? change.op === 'delete'
              ? ''
              : child(dir, change.name) + p.slice(src.length)
            : p
        const next = stars.map(adjust).filter(Boolean)
        bookmark(next)
        localStorage.setItem(bookmarkKey, JSON.stringify(next))
        remember((a) => a.map(adjust).filter(Boolean))
        back((a) => a.map(adjust).filter(Boolean))
        forward((a) => a.map(adjust).filter(Boolean))
        setTree((a) => new Map([...a].filter(([key]) => key !== src && !key.startsWith(src + '/'))))
      }
      if (dir !== dest) {
        const fresh = await window.pier.list(id, dir).catch(() => undefined)
        if (fresh) cache(fresh)
        expand((a) => new Set([...a, dir]))
      }
      stage(undefined)
      await visit(dest, 'reset')
      notify({ mkdir: '已新建目录', rename: '已重命名', delete: '已删除' }[change.op])
    } finally {
      wait('')
    }
  }
  const blocked = !!busy || !path
  return (
    <section className={'ssh-files' + (open ? ' expanded' : '')} style={{ height: open ? height + '%' : 37 }}>
      <div className="ssh-toolbar file-tools">
        <button
          className="ssh-disclosure"
          onClick={toggle}
          aria-expanded={open}
          title={open ? '折叠文件管理' : '展开文件管理'}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <FolderOpen size={15} />
          SFTP
        </button>
        {!open ? (
          <span className="ssh-collapsed-path">{busy || failure || path}</span>
        ) : (
          <>
            <button
              className="tree-button"
              title="切换目录树"
              disabled={dual}
              aria-pressed={tree && !dual}
              onClick={() => showTree(!tree)}
            >
              <PanelLeft />
            </button>
            <button
              aria-label="跟随终端目录"
              title={follow ? '已跟随终端目录，点击暂停' : '跟随终端目录'}
              aria-pressed={follow}
              className={follow ? 'tool-active' : ''}
              onClick={() => {
                localStorage.setItem('ssh-follow-' + id, follow ? 'off' : 'on')
                track(!follow)
              }}
            >
              {follow ? <Link2 /> : <Link2Off />}
              <span>跟随</span>
            </button>
            <button
              title="双栏文件管理"
              className={dual ? 'tool-active' : ''}
              disabled={blocked}
              onClick={() => {
                if (dual) {
                  setLocal(undefined)
                  setRootId('')
                  setParts([])
                } else {
                  void readLocal()
                }
              }}
            >
              <Columns2 />
              <span>双栏</span>
            </button>
            <span className="ssh-divider" />
            <button
              className="file-track"
              title="后退"
              disabled={blocked || !past.length}
              onClick={() => visit(past.at(-1)!, 'back')}
            >
              <ArrowLeft />
            </button>
            <button
              className="file-track"
              title="前进"
              disabled={blocked || !future.length}
              onClick={() => visit(future.at(-1)!, 'forward')}
            >
              <ArrowRight />
            </button>
            <button title="主目录" disabled={!!busy} onClick={() => visit('.')}>
              <House />
            </button>
            <button title="上一级目录" disabled={blocked || path === '/'} onClick={() => visit(parent(path))}>
              <ArrowUp />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!busy)
                  void visit(
                    entry.startsWith('/') || entry === '.' || !path ? entry || '.' : child(path, entry),
                  )
              }}
            >
              <input
                value={entry}
                aria-label="远程路径"
                disabled={!!busy}
                spellCheck={false}
                placeholder="输入路径，回车打开"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setEntry(e.target.value)}
              />
            </form>
            <button
              className={stars.includes(path) ? 'path-starred' : ''}
              disabled={blocked}
              title={stars.includes(path) ? '取消收藏' : '收藏当前目录'}
              onClick={() => star(path)}
            >
              <Star fill={stars.includes(path) ? 'currentColor' : 'none'} />
            </button>
            <button title="收藏和历史" disabled={blocked} onClick={paths}>
              <History />
            </button>
            <button
              disabled={blocked}
              title="新建目录"
              onClick={() => stage({ dir: path, change: { op: 'mkdir', name: '' } })}
            >
              <FolderPlus />
            </button>
            <button
              disabled={blocked}
              title="筛选文件"
              className={finding ? 'tool-active' : ''}
              onClick={() => {
                find(!finding)
                search('')
              }}
            >
              <Search />
            </button>
            <button
              className="ssh-upload"
              disabled={blocked}
              onClick={() => transfer('up', picked, !dual || !picked.length)}
            >
              <Upload size={14} />
              上传{dual && picked.length ? ' ' + picked.length : ''}
            </button>
            {selected.length > 0 && (
              <button className="file-get" disabled={blocked} onClick={() => transfer('down', selected)}>
                <Download />
                下载 {selected.length}
              </button>
            )}
            <button title="刷新文件" disabled={!!busy} onClick={() => visit(path || '.')}>
              <RefreshCw className={busy ? 'spin' : ''} />
            </button>
            <button title="目录操作" disabled={blocked} onClick={(e) => context(e, path)}>
              <MoreHorizontal />
            </button>
          </>
        )}
      </div>
      {open && (
        <>
          {finding && (
            <div className="file-filter">
              <Search size={13} />
              <input
                autoFocus
                value={filter}
                placeholder="按名称筛选远程文件"
                onChange={(e) => {
                  search(e.target.value)
                  select([])
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    find(false)
                    search('')
                  }
                }}
              />
              <button
                onClick={() => {
                  find(false)
                  search('')
                }}
              >
                <X size={13} />
              </button>
            </div>
          )}
          <div className="sftp-body">
            {dual ? (
              <div className="local-side">
                <div className="local-address">
                  <Monitor size={13} />
                  <bdi title={local.path}>{local.path}</bdi>
                  <button
                    title="本地上一级"
                    disabled={!!busy || !parts.length}
                    onClick={() => readLocal(parts.slice(0, -1))}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button title="刷新本地目录" disabled={!!busy} onClick={() => readLocal(parts)}>
                    <RefreshCw size={13} />
                  </button>
                  <button title="选择本地目录" disabled={!!busy} onClick={() => readLocal()}>
                    <FolderOpen size={14} />
                  </button>
                </div>
                <FileGrid
                  local
                  compact
                  files={local.files}
                  busy={!!busy}
                  filter=""
                  checked={picked}
                  select={pick}
                  visit={(file) => readLocal([...parts, file.name])}
                  transfer={(name) => transfer('up', [name])}
                />
              </div>
            ) : (
              tree &&
              remote && (
                <FolderTree
                  current={path}
                  busy={blocked}
                  expanded={expanded}
                  loading={loading}
                  branches={branches}
                  toggle={fold}
                  visit={(p) => visit(p)}
                  context={(e, p, file) => context(e, file ? parent(p) : p, file)}
                />
              )
            )}
            <div className="remote-side">
              {dual && (
                <div className="local-address">
                  <FolderOpen size={13} />
                  远程<bdi title={path}>{path}</bdi>
                </div>
              )}
              {failure ? (
                <div className="ssh-file-status">
                  {failure}
                  <button onClick={() => visit('.')}>重试</button>
                </div>
              ) : remote ? (
                <FileGrid
                  key={path}
                  preview={(name) => openText(name, 'view')}
                  files={remote.files}
                  busy={!!busy}
                  filter={filter}
                  compact={dual}
                  checked={selected}
                  select={select}
                  visit={(file) => visit(child(path, file.name))}
                  transfer={(name) => transfer('down', [name])}
                  context={(e, f) => context(e, path, f)}
                />
              ) : (
                <div className="ssh-file-status">读取目录…</div>
              )}
            </div>
          </div>
          <div className="file-bottom">
            {busy ? (
              <>
                <LoaderCircle size={12} className="spin" />
                {busy}
              </>
            ) : (
              <>
                <span>{remote?.files.length ?? 0} 项</span>
                {!!selected.length && <span>已选 {selected.length} 个远程文件</span>}
                <div className="grow" />
                <span>{dual ? '本地 ⇄ 远程' : '右键查看更多操作'}</span>
              </>
            )}
          </div>
        </>
      )}
      {menu && <ContextMenu menu={menu} close={() => setMenu(undefined)} />}
      {operation && (
        <FileDialog operation={operation} busy={!!busy} close={() => stage(undefined)} apply={apply} />
      )}
      {!!errors.length && (
        <Modal title={errors.length + ' 个文件传输失败'} close={() => issues([])}>
          <pre className="plan">{errors.join('\n')}</pre>
          <footer>
            <div className="grow" />
            <button className="primary" onClick={() => issues([])}>
              知道了
            </button>
          </footer>
        </Modal>
      )}
    </section>
  )
}

function FileDialog({
  operation,
  busy,
  close,
  apply,
}: {
  operation: Operation
  busy: boolean
  close: () => void
  apply: (dir: string, change: FileChange) => Promise<void>
}) {
  const { dir, change } = operation
  const remove = change.op === 'delete'
  const [name, set] = useState(remove ? '' : change.name)
  const [err, report] = useState('')
  const title = { mkdir: '新建目录', rename: '重命名', delete: '删除远程项目' }[change.op]
  return (
    <Modal title={title} small busy={busy} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          report('')
          void apply(dir, change.op === 'delete' ? change : { ...change, name }).catch((e) =>
            report(message(e)),
          )
        }}
      >
        <fieldset disabled={busy}>
          <p className="file-caption">{change.op === 'mkdir' ? dir : child(dir, change.file.name)}</p>
          {remove ? (
            <p>
              确认从服务器删除这个
              {change.file.type === 'directory'
                ? '空目录'
                : change.file.type === 'link'
                  ? '符号链接'
                  : '文件'}
              ？此操作无法撤销。
            </p>
          ) : (
            <label>
              {change.op === 'mkdir' ? '目录名称' : '新名称'}
              <input
                required
                autoFocus
                value={name}
                onChange={(e) => set(e.target.value)}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          {err && <div className="error">{err}</div>}
          <footer>
            <div className="grow" />
            <button type="button" onClick={close}>
              取消
            </button>
            <button
              type="submit"
              disabled={!remove && !name.trim()}
              className={remove ? 'danger' : 'primary'}
            >
              <Check size={14} />
              {remove ? '确认删除' : '确定'}
            </button>
          </footer>
        </fieldset>
      </form>
    </Modal>
  )
}
