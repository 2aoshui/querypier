import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Eraser, LockKeyhole, Minus, Plus, GripHorizontal, RefreshCw, SquareTerminal } from 'lucide-react'
import type { Profile } from '../shared/types'
import { QuickBar, type DraftHandle, type SessionTarget } from './QuickBar'
import { followShell } from './shell-path'
import { RemoteFiles } from './RemoteFiles'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

interface Props {
  tabId: string
  profile: Profile
  appearance: string
  density: string
  defaultFontSize: number
  sessions: SessionTarget[]
  active: boolean
  disconnected?: string
  reconnectSeq?: number
  onReconnect: () => Promise<'ok' | 'prompt' | string>
  onNewTerminal: () => void
  notify: (message: string, error?: boolean) => void
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function terminalLineHeight(density: string) {
  return density === 'compact' ? 1.12 : density === 'spacious' ? 1.32 : 1.2
}

export function Terminal({
  tabId,
  appearance,
  density,
  defaultFontSize,
  profile,
  sessions,
  active,
  disconnected,
  reconnectSeq = 0,
  onReconnect,
  onNewTerminal,
  notify,
}: Props) {
  const { id } = profile
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<XTerm | null>(null)
  const fitter = useRef<FitAddon | null>(null)
  const startedRef = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const disconnectedRef = useRef(disconnected)
  disconnectedRef.current = disconnected
  const reconnectingRef = useRef(false)
  const banneredDisconnectRef = useRef<string | undefined>(undefined)
  const triggerReconnectRef = useRef<() => Promise<void>>(async () => {})
  const [dimensions, setDimensions] = useState('')
  const [fontSize, setFontSize] = useState(defaultFontSize)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const [cwd, setCwd] = useState('')
  const [filesVisible, setFilesVisible] = useState(true)
  const [ready, enable] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [height, resize] = useState(37)
  const draft = useRef<DraftHandle>(null)

  const triggerReconnect = async () => {
    if (!disconnectedRef.current || reconnectingRef.current) return
    reconnectingRef.current = true
    setReconnecting(true)
    setFailure('')
    terminal.current?.write(
      `\x1b[90m正在重新连接 ${profile.user}@${profile.host}:${profile.port}…\x1b[0m\r\n`,
    )
    try {
      const result = await onReconnect()
      if (result === 'prompt') {
        reconnectingRef.current = false
        setReconnecting(false)
        terminal.current?.write('\x1b[90m请在弹窗中输入凭据后继续连接…\x1b[0m\r\n')
      } else if (result !== 'ok') {
        reconnectingRef.current = false
        setReconnecting(false)
        terminal.current?.write(`\x1b[31m重连失败 · ${result} — 按 Enter 键重试\x1b[0m\r\n`)
      }
    } catch (error) {
      reconnectingRef.current = false
      setReconnecting(false)
      terminal.current?.write(`\x1b[31m重连失败 · ${reason(error)} — 按 Enter 键重试\x1b[0m\r\n`)
    }
  }
  triggerReconnectRef.current = triggerReconnect

  useEffect(() => {
    setFontSize(defaultFontSize)
  }, [defaultFontSize])

  // Keep a single xterm instance per tab so scrollback survives disconnects and reconnects.
  useEffect(() => {
    const host = element.current!
    const term = new XTerm({
      theme: {
        background: '#222428',
        foreground: '#bcbec4',
        cursor: '#74a5fa',
        cursorAccent: '#222428',
        selectionBackground: '#74a5fa55',
        black: '#2b2d30',
        red: '#e56b73',
        green: '#6aab73',
        yellow: '#cf8e6d',
        blue: '#56a8f5',
        magenta: '#b38ec4',
        cyan: '#2aacb8',
      },
      fontFamily: 'Cascadia Mono, Consolas, monospace',
      lineHeight: terminalLineHeight(density),
      fontSize: defaultFontSize,
      cursorBlink: true,
      scrollback: 10000,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    fitter.current = fit
    term.open(host)
    terminal.current = term
    startedRef.current = false
    banneredDisconnectRef.current = undefined
    const stopFollowing = followShell(term, setCwd)

    // Let Chromium dispatch native clipboard events to xterm. Ctrl+C without selection sends SIGINT.
    term.attachCustomKeyEventHandler((event) => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey) return true
      const key = event.key.toLowerCase()
      return !(key === 'v' || (key === 'c' && term.hasSelection()))
    })
    const unsubscribe = window.pier.onShell((event) => {
      if (event.id === id && (!event.termId || event.termId === tabId) && event.data) {
        term.write(event.data)
      }
    })
    term.onData((text) => {
      if (disconnectedRef.current) {
        if ((text === '\r' || text === '\n') && !reconnectingRef.current) {
          void triggerReconnectRef.current()
        }
        return
      }
      if (startedRef.current) window.pier.write(id, text, tabId)
    })
    term.onResize(({ cols, rows }) => {
      setDimensions(cols + ' × ' + rows)
      if (startedRef.current && !disconnectedRef.current) window.pier.resize(id, cols, rows, tabId)
    })
    const refit = () => {
      if (host.clientWidth && host.clientHeight) fit.fit()
    }
    const observer = new ResizeObserver(refit)
    observer.observe(host)
    return () => {
      startedRef.current = false
      observer.disconnect()
      unsubscribe()
      terminal.current = null
      fitter.current = null
      stopFollowing()
      term.dispose()
    }
  }, [id, tabId])

  // Start (or restart) the remote PTY shell while keeping the existing xterm buffer intact.
  useEffect(() => {
    const term = terminal.current
    const host = element.current
    const fit = fitter.current
    if (!term || !host || !fit) return
    if (disconnected) {
      startedRef.current = false
      reconnectingRef.current = false
      setReconnecting(false)
      enable(false)
      if (banneredDisconnectRef.current !== disconnected) {
        banneredDisconnectRef.current = disconnected
        term.write(`\r\n\x1b[33m[SSH 已断开 · ${disconnected} — 按 Enter 键重新连接]\x1b[0m\r\n`)
      }
      return
    }
    banneredDisconnectRef.current = undefined
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      if (cancelled) return
      if (host.clientWidth && host.clientHeight) fit.fit()
      const { cols, rows } = term
      setDimensions(cols + ' × ' + rows)
      if (reconnectSeq > 0) term.write('\x1b[32m[已重新连接]\x1b[0m\r\n')
      window.pier
        .start(id, cols, rows, tabId)
        .then(() => {
          if (cancelled) return
          startedRef.current = true
          reconnectingRef.current = false
          setReconnecting(false)
          enable(true)
          if (term.cols !== cols || term.rows !== rows) {
            window.pier.resize(id, term.cols, term.rows, tabId)
          }
          if (activeRef.current) term.focus()
        })
        .catch((error) => {
          if (cancelled) return
          reconnectingRef.current = false
          setReconnecting(false)
          setFailure(reason(error))
        })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [id, tabId, retry, reconnectSeq, disconnected])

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
  }, [appearance, id, tabId])

  useEffect(() => {
    const term = terminal.current
    const host = element.current
    if (!term) return
    term.options.fontSize = fontSize
    term.options.lineHeight = terminalLineHeight(density)
    // Font and density changes update cell dimensions without necessarily resizing the enclosing panel.
    if (active && host?.clientWidth && host.clientHeight) fitter.current?.fit()
  }, [active, fontSize, density, id, tabId])

  useEffect(() => {
    if (active) terminal.current?.focus()
  }, [active, id, tabId])

  return (
    <div className="ssh-workbench">
      <div className="ssh-toolbar">
        <LockKeyhole size={14} className={disconnected ? 'ssh-disconnected-icon' : 'ssh-connected'} />
        <span className="ssh-address">
          {profile.user}@{profile.host}:{profile.port}
        </span>
        <span className={'ssh-indicator' + (disconnected ? ' disconnected' : '')}>
          {reconnecting ? '重连中…' : disconnected ? '已断开 · 按 Enter 重连' : ready ? '已连接' : '连接中'}
        </span>
        <span className="ssh-divider" />
        <span className="ssh-dimensions">{dimensions}</span>
        <button title="缩小字号" disabled={fontSize <= 10} onClick={() => setFontSize(fontSize - 1)}>
          <Minus size={14} />
        </button>
        <button title={'重置为默认字号 (' + defaultFontSize + 'px)'} onClick={() => setFontSize(defaultFontSize)}>
          {fontSize}px
        </button>
        <button title="放大字号" disabled={fontSize >= 26} onClick={() => setFontSize(fontSize + 1)}>
          <Plus size={14} />
        </button>
        <span className="ssh-divider" />
        {disconnected ? (
          <button
            className="ssh-reconnect"
            disabled={reconnecting}
            title="重新连接 SSH（也可在终端中直接按 Enter）"
            onClick={() => void triggerReconnect()}
          >
            <RefreshCw size={14} />
            {reconnecting ? '重连中…' : '重新连接'}
          </button>
        ) : (
          <button title="在同一服务器上新开一个独立终端窗口" onClick={onNewTerminal}>
            <SquareTerminal size={14} />
            新开终端
          </button>
        )}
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
      <QuickBar
        targetId={id + '::' + tabId}
        ready={ready && !disconnected}
        active={active}
        cwd={cwd}
        session={{ name: profile.name, user: profile.user, host: profile.host, port: profile.port }}
        sessions={sessions}
        notify={notify}
        draft={draft}
      />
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
        key={id + ':' + reconnectSeq}
        id={id}
        termId={tabId}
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
