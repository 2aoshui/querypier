import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Eraser, LockKeyhole, Minus, Plus, GripHorizontal } from 'lucide-react'
import type { Profile } from '../shared/types'
import { QuickBar, type DraftHandle } from './QuickBar'
import { followShell } from './shell-path'
import { RemoteFiles } from './RemoteFiles'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

interface Props {
  profile: Profile
  appearance: string
  sessions: Profile[]
  active: boolean
  notify: (message: string, error?: boolean) => void
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function Terminal({ appearance, profile, sessions, active, notify }: Props) {
  const { id } = profile
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<XTerm | null>(null)
  const fitter = useRef<FitAddon | null>(null)
  const [dimensions, setDimensions] = useState('')
  const [fontSize, setFontSize] = useState(14)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const [cwd, setCwd] = useState('')
  const [filesVisible, setFilesVisible] = useState(true)
  const [ready, enable] = useState(false)
  const [height, resize] = useState(37)
  const draft = useRef<DraftHandle>(null)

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
    const stopFollowing = followShell(term, setCwd)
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
          enable(true)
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
      stopFollowing()
      term.dispose()
    }
  }, [id, retry])
  useEffect(() => {
    if (!terminal.current || !element.current) return
    const colors = getComputedStyle(element.current)
    const color = (name: string) => colors.getPropertyValue('--' + name).trim()
    terminal.current.options.minimumContrastRatio = 4.5
    terminal.current.options.theme = {
      background: color('tab'),
      foreground: color('text'),
      cursor: color('accent'),
      cursorAccent: color('tab'),
      selectionBackground: color('accent') + '55',
      green: color('green'),
      blue: color('blue'),
      red: color('red'),
      yellow: color('number'),
      magenta: color('keyword'),
    }
  }, [appearance, retry, id])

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
        <span className="ssh-indicator">{ready ? '已连接' : '连接中'}</span>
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
      <QuickBar id={id} ready={ready} active={active} sessions={sessions} notify={notify} draft={draft} />
      {filesVisible && (
        <div
          className="file-splitter"
          role="separator"
          title="拖动调整文件区高度，双击复位"
          onDoubleClick={() => resize(37)}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box = e.currentTarget.parentElement!.getBoundingClientRect()
            resize(Math.max(22, Math.min(68, (100 * (box.bottom - e.clientY)) / box.height)))
          }}
        >
          <GripHorizontal size={14} />
        </div>
      )}
      <RemoteFiles
        cwd={cwd}
        active={active}
        key={id}
        id={id}
        notify={notify}
        open={filesVisible}
        height={height}
        fill={(text) => draft.current?.fill(text)}
        toggle={() => {
          setFilesVisible(!filesVisible)
          terminal.current?.focus()
        }}
      />
    </div>
  )
}
