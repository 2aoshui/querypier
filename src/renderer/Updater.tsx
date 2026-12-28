import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react'
import type { UpdateState } from '../shared/api'
import { Modal } from './Dialogs'
import { message, type Notify } from './model'

const pier = window.pier

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx++
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
}

function formatDate(iso?: string): string | undefined {
  if (!iso) return undefined
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function useUpdater(notify: Notify) {
  const [state, setState] = useState<UpdateState>(() => ({
    status: 'idle',
    currentVersion: import.meta.env.APP_VERSION || '0.0.0',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    bytesPerSecond: 0,
    canAutoInstall: false,
    isInstalledBuild: false,
  }))
  const [autoCheck, setAutoCheckState] = useState(() => localStorage.autoUpdate !== 'off')

  const setAutoCheck = useCallback((enabled: boolean) => {
    localStorage.autoUpdate = enabled ? 'on' : 'off'
    setAutoCheckState(enabled)
  }, [])

  useEffect(() => {
    let active = true
    void pier
      .updateState()
      .then((initial) => {
        if (active) setState(initial)
      })
      .catch(() => {})
    const stop = pier.onUpdate((next) => {
      if (active) setState(next)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    if (localStorage.autoUpdate !== 'off') {
      timer = setTimeout(() => {
        void pier.checkUpdate(true).catch(() => {})
      }, 3000)
    }
    return () => {
      active = false
      stop()
      if (timer) clearTimeout(timer)
    }
  }, [])

  const check = useCallback(async () => {
    try {
      const next = await pier.checkUpdate(false)
      setState(next)
      if (next.status === 'latest') notify('当前已是最新版本 v' + next.currentVersion)
      else if (next.status === 'error' && next.error) notify(next.error, true)
    } catch (e) {
      notify(message(e), true)
    }
  }, [notify])

  const download = useCallback(async () => {
    try {
      const next = await pier.downloadUpdate()
      setState(next)
      if (next.status === 'downloaded') notify('新版本已下载完成，可立即重启更新')
      else if (next.status === 'error' && next.error) notify(next.error, true)
    } catch (e) {
      notify(message(e), true)
    }
  }, [notify])

  const cancel = useCallback(async () => {
    try {
      setState(await pier.cancelUpdate())
    } catch (e) {
      notify(message(e), true)
    }
  }, [notify])

  const install = useCallback(async () => {
    try {
      await pier.installUpdate()
    } catch (e) {
      notify(message(e), true)
    }
  }, [notify])

  const openPage = useCallback(async () => {
    try {
      await pier.openUpdatePage()
    } catch (e) {
      notify(message(e), true)
    }
  }, [notify])

  return { state, autoCheck, setAutoCheck, check, download, cancel, install, openPage }
}

export type UpdaterController = ReturnType<typeof useUpdater>

export function UpdatePanel({
  updater,
  compact = false,
}: {
  updater: UpdaterController
  compact?: boolean
}) {
  const { state, autoCheck, setAutoCheck, check, download, cancel, install, openPage } = updater
  const busy = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'
  const hasNew =
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'downloaded' ||
    state.status === 'installing'
  const published = formatDate(state.publishedAt)

  return (
    <div className={'update-panel' + (compact ? ' compact' : '')}>
      <div className="update-head">
        <div className="update-version">
          <strong>QueryPier v{state.currentVersion}</strong>
          {state.status === 'latest' && (
            <span className="update-pill ok">
              <CheckCircle2 size={12} />
              已是最新
            </span>
          )}
          {state.status === 'available' && state.latestVersion && (
            <span className="update-pill accent">发现新版本 v{state.latestVersion}</span>
          )}
          {state.status === 'downloading' && (
            <span className="update-pill accent">下载中 {state.percent}%</span>
          )}
          {state.status === 'downloaded' && (
            <span className="update-pill ok">
              <CheckCircle2 size={12} />
              已就绪
            </span>
          )}
          {state.status === 'installing' && <span className="update-pill accent">正在启动更新…</span>}
          {state.status === 'error' && (
            <span className="update-pill err">
              <AlertCircle size={12} />
              检查失败
            </span>
          )}
        </div>
        <button className="outline" disabled={busy} onClick={() => void check()}>
          {state.status === 'checking' ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
          {state.status === 'checking' ? '正在检查…' : '检查更新'}
        </button>
      </div>

      {hasNew && state.latestVersion && (
        <div className="update-release">
          <div className="update-meta">
            <span>
              v{state.currentVersion} → <b>v{state.latestVersion}</b>
            </span>
            {published && <small>发布于 {published}</small>}
            {state.assetSize ? <small>{formatBytes(state.assetSize)}</small> : null}
          </div>

          {state.releaseNotes && <pre className="update-notes">{state.releaseNotes}</pre>}

          {state.status === 'downloading' && (
            <div className="update-progress">
              <div className="update-bar" role="progressbar" aria-valuenow={state.percent} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: state.percent + '%' }} />
              </div>
              <div className="update-progress-meta">
                <span>
                  {formatBytes(state.downloadedBytes)}
                  {state.totalBytes > 0 ? ' / ' + formatBytes(state.totalBytes) : ''}
                </span>
                <span>
                  {state.bytesPerSecond > 0 ? formatBytes(state.bytesPerSecond) + '/s · ' : ''}
                  {state.percent}%
                </span>
              </div>
            </div>
          )}

          {state.status === 'downloaded' && (
            <p className="update-ready-hint">
              {state.isInstalledBuild
                ? '安装包已校验就绪，点击下方按钮将关闭当前窗口、静默更新并自动重启。'
                : '安装包已下载就绪，点击下方按钮将关闭当前窗口并打开安装向导完成更新。'}
            </p>
          )}

          <div className="update-actions">
            {state.status === 'available' && state.canAutoInstall && (
              <button className="primary" onClick={() => void download()}>
                <Download size={14} />
                下载最新版本
              </button>
            )}
            {state.status === 'downloading' && (
              <button className="outline" onClick={() => void cancel()}>
                <X size={14} />
                取消下载
              </button>
            )}
            {state.status === 'downloaded' && (
              <button className="primary" onClick={() => void install()}>
                <RotateCcw size={14} />
                {state.isInstalledBuild ? '重启并自动更新' : '运行安装程序更新'}
              </button>
            )}
            <button className="outline" onClick={() => void openPage()}>
              <ArrowUpRight size={14} />
              打开发布页
            </button>
          </div>
        </div>
      )}

      {state.status === 'error' && state.error && (
        <div className="update-error">
          <AlertCircle size={15} />
          <span>{state.error}</span>
          <button className="outline" onClick={() => void openPage()}>
            <ArrowUpRight size={13} />
            发布页
          </button>
        </div>
      )}

      <label className="update-toggle">
        <input type="checkbox" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
        <span>启动时自动检查 GitHub 最新版本</span>
      </label>
    </div>
  )
}

export function UpdateDialog({ updater, close }: { updater: UpdaterController; close: () => void }) {
  const { state } = updater
  return (
    <Modal title="软件更新" close={close} busy={state.status === 'installing'}>
      <UpdatePanel updater={updater} />
      <footer>
        <span>更新源：GitHub Releases (2aoshui/querypier)</span>
        <div className="grow" />
        <button disabled={state.status === 'installing'} onClick={close}>
          关闭
        </button>
      </footer>
    </Modal>
  )
}
