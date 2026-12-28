import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import {
  Activity,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  Eraser,
  File,
  Folder,
  FolderOpen,
  House,
  LoaderCircle,
  LockKeyhole,
  Minus,
  Plus,
  RefreshCw,
  Upload,
} from 'lucide-react'
import type { Profile, RemoteFile } from '../shared/types'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

interface Props {
  profile: Profile
  active: boolean
  notify: (message: string, error?: boolean) => void
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function Terminal({ profile, active, notify }: Props) {
  const { id } = profile
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<XTerm | null>(null)
  const fitter = useRef<FitAddon | null>(null)
  const [dimensions, setDimensions] = useState('')
  const [fontSize, setFontSize] = useState(14)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const [filesVisible, setFilesVisible] = useState(true)

  useEffect(() => {
    const host = element.current!
    const term = new XTerm({
      theme: {
        background: '#11131a',
        foreground: '#e5e7f2',
        cursor: '#b4aaff',
        cursorAccent: '#11131a',
        selectionBackground: '#6358ac94',
        black: '#242631',
        red: '#ff8498',
        green: '#75d8b4',
        yellow: '#f1cc85',
        blue: '#8eafff',
        magenta: '#c499f5',
        cyan: '#76dced',
      },
      fontFamily: 'Cascadia Mono, Consolas, monospace',
      lineHeight: 1.2,
      fontSize: 14,
      cursorBlink: true,
      scrollback: 10000,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    fitter.current = fit
    term.open(host)
    terminal.current = term
    let disposed = false
    let started = false

    // Let Chromium dispatch native clipboard events to xterm. Ctrl+C without selection sends SIGINT.
    term.attachCustomKeyEventHandler((event) => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey) return true
      const key = event.key.toLowerCase()
      return !(key === 'v' || (key === 'c' && term.hasSelection()))
    })
    const unsubscribe = window.pier.onShell((event) => {
      if (event.id === id && event.data) term.write(event.data)
    })
    term.onData((text) => {
      if (started) window.pier.write(id, text)
    })
    term.onResize(({ cols, rows }) => {
      setDimensions(cols + ' × ' + rows)
      if (started) window.pier.resize(id, cols, rows)
    })
    const refit = () => {
      if (host.clientWidth && host.clientHeight) fit.fit()
    }
    const observer = new ResizeObserver(refit)
    observer.observe(host)
    const frame = requestAnimationFrame(() => {
      refit()
      const { cols, rows } = term
      setDimensions(cols + ' × ' + rows)
      window.pier
        .start(id, cols, rows)
        .then(() => {
          if (disposed) return
          started = true
          if (term.cols !== cols || term.rows !== rows) window.pier.resize(id, term.cols, term.rows)
        })
        .catch((error) => {
          if (!disposed) setFailure(reason(error))
        })
    })
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      unsubscribe()
      terminal.current = null
      fitter.current = null
      term.dispose()
    }
  }, [id, retry])

  useEffect(() => {
    const term = terminal.current
    if (!active || !term) return
    term.options.fontSize = fontSize
    term.focus()
    // Font changes update cell dimensions without necessarily resizing the enclosing panel.
    fitter.current?.fit()
  }, [active, fontSize, retry, id])

  return (
    <div className="ssh-workbench">
      <div className="ssh-toolbar">
        <LockKeyhole size={14} className="ssh-connected" />
        <span className="ssh-address">
          {profile.user}@{profile.host}:{profile.port}
        </span>
        <LinuxMonitor key={id} id={id} active={active} notify={notify} />
        <span className="ssh-divider" />
        <span className="ssh-dimensions">{dimensions}</span>
        <button title="缩小字号" disabled={fontSize <= 10} onClick={() => setFontSize(fontSize - 1)}>
          <Minus size={14} />
        </button>
        <button title="重置字号" onClick={() => setFontSize(14)}>
          {fontSize}px
        </button>
        <button title="放大字号" disabled={fontSize >= 26} onClick={() => setFontSize(fontSize + 1)}>
          <Plus size={14} />
        </button>
        <span className="ssh-divider" />
        <button
          title="清除滚动记录"
          onClick={() => {
            terminal.current?.clear()
            terminal.current?.focus()
          }}
        >
          <Eraser size={15} />
          清屏
        </button>
      </div>
      <div className="ssh-screen">
        <div className="ssh-xterm" ref={element} />
        {failure && (
          <div className="ssh-failure">
            <span>无法启动终端 · {failure}</span>
            <button
              onClick={() => {
                setFailure('')
                setRetry(retry + 1)
              }}
            >
              重试
            </button>
          </div>
        )}
      </div>
      <RemoteFiles
        key={id}
        id={id}
        notify={notify}
        open={filesVisible}
        toggle={() => {
          setFilesVisible(!filesVisible)
          terminal.current?.focus()
        }}
      />
    </div>
  )
}

function LinuxMonitor({ id, active, notify }: Omit<Props, 'profile'> & { id: string }) {
  const [enabled, setEnabled] = useState(false)
  const [usage, setUsage] = useState<{ cpu: number; ram: number }>()
  const alertUser = useRef(notify)
  useEffect(() => {
    alertUser.current = notify
  }, [notify])
  useEffect(() => {
    if (!enabled || !active) return
    let stopped = false
    let timer: number | undefined
    async function sample() {
      try {
        const current = await window.pier.monitor(id)
        if (stopped) return
        setUsage(current)
        timer = window.setTimeout(sample, 5000)
      } catch (error) {
        if (stopped) return
        setEnabled(false)
        alertUser.current(reason(error), true)
      }
    }
    void sample()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [active, enabled, id])
  return (
    <button
      className="ssh-monitor"
      aria-pressed={enabled}
      title={enabled ? '停止远程监控' : '开启 Linux 远程监控，每 5 秒通过 SFTP 读取 CPU 和内存用量'}
      onClick={() => {
        setUsage(undefined)
        setEnabled(!enabled)
      }}
    >
      <Activity size={15} />
      {!enabled ? '远程监控' : usage ? 'CPU ' + usage.cpu + '% · 内存 ' + usage.ram + '%' : '采样中…'}
    </button>
  )
}

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return bytes + ' B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return (bytes / 1024 ** power).toFixed(1) + ' ' + units[power]
}

function RemoteFiles({
  id,
  notify,
  open,
  toggle,
}: {
  id: string
  notify: Props['notify']
  open: boolean
  toggle: () => void
}) {
  const [location, setLocation] = useState('')
  const [entry, setEntry] = useState('')
  const [files, setFiles] = useState<RemoteFile[]>([])
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')
  const mounted = useRef(false)
  const list = useRef<HTMLDivElement>(null)

  async function show(path: string) {
    setBusy('正在读取目录')
    setFailure('')
    try {
      const result = await window.pier.list(id, path)
      if (!mounted.current) return
      setLocation(result.path)
      setEntry(result.path)
      setFiles(result.files)
      list.current?.scrollTo(0, 0)
    } catch (error) {
      setFailure(reason(error))
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    mounted.current = true
    const frame = requestAnimationFrame(() => void show('.'))
    return () => {
      mounted.current = false
      cancelAnimationFrame(frame)
    }
  }, [id])

  async function transfer(path: string, direction: 'up' | 'down') {
    const uploading = direction === 'up'
    setBusy(uploading ? '正在上传' : '正在下载')
    try {
      const saved = await window.pier.transfer(id, path, direction)
      if (!saved) return
      notify((uploading ? '已上传 ' : '已下载 ') + saved)
      if (uploading && mounted.current) await show(location)
    } catch (error) {
      notify(reason(error), true)
    } finally {
      setBusy('')
    }
  }

  const base = location.endsWith('/') ? location : location + '/'
  const blocked = !!busy || !!failure || !location
  return (
    <section className={'ssh-files' + (open ? ' ssh-expanded' : '')}>
      <div className="ssh-toolbar">
        <button className="ssh-disclosure" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <FolderOpen size={15} /> SFTP
        </button>
        <span className="ssh-divider" />
        {open ? (
          <>
            <button title="主目录" disabled={!!busy} onClick={() => show('.')}>
              <House size={15} />
            </button>
            <button
              title="上一级目录"
              disabled={!!busy || !location || location === '/'}
              onClick={() => show(base + '..')}
            >
              <ArrowUp size={15} />
            </button>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (!busy) void show(entry || '.')
              }}
            >
              <input
                aria-label="远程路径"
                placeholder="输入路径，回车打开目录"
                value={entry}
                disabled={!!busy}
                onChange={(event) => setEntry(event.target.value)}
              />
            </form>
            <button title="刷新" disabled={!!busy} onClick={() => show(location || '.')}>
              <RefreshCw size={14} />
            </button>
            <button className="ssh-upload" disabled={blocked} onClick={() => transfer(location, 'up')}>
              <Upload size={14} />
              上传
            </button>
          </>
        ) : (
          <span className="ssh-collapsed-path">{busy || failure || location}</span>
        )}
      </div>
      <div className="ssh-list" ref={list} hidden={!open}>
        <div className="ssh-row ssh-heading">
          <span>名称</span>
          <span>大小</span>
          <span>修改时间</span>
          <span />
        </div>
        {busy || failure || files.length === 0 ? (
          <div className="ssh-file-status" role="status">
            {busy && <LoaderCircle className="ssh-spinner" size={15} />}
            {busy || failure || '空目录'}
            {failure && !busy && <button onClick={() => show(entry || '.')}>重试</button>}
          </div>
        ) : (
          files.map((file) => {
            const path = base + file.name
            return (
              <div key={file.name} className="ssh-row">
                {file.directory ? (
                  <button title={file.name} onClick={() => show(path)}>
                    <Folder size={15} />
                    <bdi>{file.name}</bdi>
                  </button>
                ) : (
                  <span title={file.name}>
                    <File size={15} />
                    <bdi>{file.name}</bdi>
                  </span>
                )}
                <span>{file.directory ? '—' : formatSize(file.size)}</span>
                <span>{file.mtime ? new Date(file.mtime * 1000).toLocaleString('sv-SE') : '—'}</span>
                {!file.directory && (
                  <button title="下载文件" onClick={() => transfer(path, 'down')}>
                    <Download size={14} />
                    下载
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
