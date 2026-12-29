import { useState } from 'react'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Check,
  CopyMinus,
  Pin,
  PinOff,
  Rows3,
  Layers,
  Save,
  SquareTerminal,
  X,
} from 'lucide-react'
import { message, type Tab } from './model'
import { saveUnsavedTabs, type DraftAction } from './drafts'
import type { Profile } from '../shared/types'
import { Modal } from './Dialogs'
import { ContextMenu, type MenuState } from './ContextMenu'

export type TabAction = { x: number; y: number; id?: string }

export function ConnectionActionModal({
  type,
  profile,
  isOnline,
  unsaved,
  savers,
  onProceed,
  close,
}: {
  type: 'delete' | 'disconnect'
  profile: Profile
  isOnline: boolean
  unsaved: Tab[]
  savers: Map<string, () => Promise<boolean>>
  onProceed: (keepDrafts: boolean) => Promise<void>
  close: () => void
}) {
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const verb = type === 'delete' ? '删除' : '断开'

  async function run(action: DraftAction) {
    if (busy) return
    wait(true)
    report('')
    try {
      if (action === 'save' && unsaved.length) {
        const res = await saveUnsavedTabs(unsaved, savers)
        if (!res.ok) {
          report(res.reason)
          return
        }
      }
      await onProceed(action === 'keep')
      close()
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }

  return (
    <Modal title={type === 'delete' ? '删除连接' : '断开连接'} busy={busy} close={close} small={!unsaved.length}>
      <p>
        {type === 'delete'
          ? isOnline
            ? '删除「' + profile.name + '」将先断开当前连接，数据库文件和远端数据会保留。'
            : '删除「' + profile.name + '」的本地连接配置？数据库文件和远端数据会保留。'
          : '断开「' + profile.name + '」并关闭相关标签？'}
        {unsaved.length > 0 &&
          ' 其中有 ' + unsaved.length + ' 个未保存的查询草稿，可选择保留为离线草稿（不自动执行）或先保存。'}
      </p>
      {unsaved.length > 0 && (
        <div className="close-list">
          {unsaved.map((t) => (
            <div key={t.id}>
              <span>{t.profile.name === t.name ? t.name : t.profile.name + ' · ' + t.name}</span>
              <small>未保存草稿</small>
            </div>
          ))}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      <footer>
        {unsaved.length > 0 && (
          <button className="danger-text" disabled={busy} onClick={() => void run('discard')}>
            放弃草稿并{verb}
          </button>
        )}
        <div className="grow" />
        <button disabled={busy} onClick={close}>
          取消
        </button>
        {unsaved.length > 0 ? (
          <>
            <button disabled={busy} onClick={() => void run('save')}>
              <Save />
              保存后{verb}
            </button>
            <button className="primary" disabled={busy} onClick={() => void run('keep')}>
              <Check />
              保留离线草稿
            </button>
          </>
        ) : (
          <button className="primary" disabled={busy} onClick={() => void run('discard')}>
            <Check />
            确认
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function TabActions({
  wrap,
  toggle,
  tabs,
  menu,
  hide,
  savers,
  closeTab,
  removeTabs,
  disconnect,
  closeShell,
  openNewTerminal,
  togglePin,
}: {
  wrap: boolean
  toggle: () => void
  tabs: Tab[]
  menu?: TabAction
  hide: () => void
  savers: Map<string, () => Promise<boolean>>
  closeTab: (t: Tab) => void
  removeTabs: (t: Tab[]) => void
  disconnect: (id: string, keepDrafts?: boolean) => Promise<void>
  closeShell: (t: Tab) => Promise<void>
  openNewTerminal: (profile: Profile) => void
  togglePin: (t: Tab) => void
}) {
  const [batch, stage] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const targets = tabs.filter((tab) => batch.includes(tab.id))
  const targetIds = new Set(targets.map((t) => t.id))
  const unsaved = targets.filter((t) => t.dirty)
  const shells = targets.filter((t) => t.profile.kind === 'ssh')
  const disconnectIds = new Set(
    shells
      .map((t) => t.profile.id)
      .filter((pid) => !tabs.some((o) => !targetIds.has(o.id) && o.profile.id === pid)),
  )
  function request(items: Tab[]) {
    if (!items.length) return
    const ids = new Set(items.map((t) => t.id))
    const willDisconnect = items.some(
      (t) => t.profile.kind === 'ssh' && !tabs.some((o) => !ids.has(o.id) && o.profile.id === t.profile.id),
    )
    if (!items.some((t) => t.dirty) && !willDisconnect) {
      for (const tab of items) {
        if (tab.profile.kind === 'ssh') void closeShell(tab)
      }
      return removeTabs(items)
    }
    report('')
    stage(items.map((t) => t.id))
  }
  async function finish(action: DraftAction) {
    if (busy) return
    wait(true)
    report('')
    try {
      if (action === 'save' && unsaved.length) {
        const res = await saveUnsavedTabs(unsaved, savers)
        if (!res.ok) {
          report(res.reason)
          return
        }
      }
      const keepDrafts = action === 'keep'
      for (const id of disconnectIds) await disconnect(id, keepDrafts)
      for (const tab of shells) {
        if (!disconnectIds.has(tab.profile.id)) await closeShell(tab)
      }
      removeTabs(keepDrafts ? targets.filter((t) => !t.dirty) : targets)
      stage([])
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  if (targets.length)
    return (
      <Modal title={'关闭 ' + targets.length + ' 个标签'} busy={busy} close={() => stage([])}>
        <p>
          以下标签将关闭。{unsaved.length > 0 && '其中 ' + unsaved.length + ' 个查询尚未保存。'}
          {disconnectIds.size > 0 && '将断开 ' + disconnectIds.size + ' 个 SSH 连接，并中止其中的文件传输。'}
        </p>
        <div className="close-list">
          {targets.map((t) => (
            <div key={t.id}>
              <span>{t.profile.name === t.name ? t.name : t.profile.name + ' · ' + t.name}</span>
              <small>
                {t.dirty
                  ? '未保存'
                  : t.profile.kind === 'ssh'
                    ? disconnectIds.has(t.profile.id)
                      ? '断开 SSH'
                      : '关闭终端'
                    : ''}
              </small>
            </div>
          ))}
        </div>
        {err && <p className="error">{err}</p>}
        <footer>
          {unsaved.length > 0 && (
            <button className="danger-text" disabled={busy} onClick={() => void finish('discard')}>
              放弃更改并关闭
            </button>
          )}
          <div className="grow" />
          <button disabled={busy} onClick={() => stage([])}>
            取消
          </button>
          {unsaved.length > 0 && (
            <button disabled={busy} onClick={() => void finish('save')}>
              <Save />
              保存并关闭
            </button>
          )}
          <button
            className="primary"
            disabled={busy}
            onClick={() => void finish(unsaved.length ? 'keep' : 'discard')}
          >
            {unsaved.length ? '保留未保存草稿' : '确认关闭'}
          </button>
        </footer>
      </Modal>
    )
  if (!menu) return null
  const i = tabs.findIndex((t) => t.id === menu.id),
    t = tabs[i]
  if (menu.id && !t) return null
  const unpinnedAll = tabs.filter((o) => !o.pinned)
  const items: MenuState['items'] = []
  if (t) {
    const others = tabs.filter((o) => o.id !== t.id && !o.pinned)
    const left = tabs.slice(0, i).filter((o) => !o.pinned)
    const right = tabs.slice(i + 1).filter((o) => !o.pinned)
    items.push({
      icon: t.pinned ? PinOff : Pin,
      label: t.pinned ? '取消固定' : '固定到最前',
      run: () => togglePin(t),
    })
    if (t.profile.kind === 'ssh') {
      items.push({ icon: SquareTerminal, label: '新开终端标签', run: () => openNewTerminal(t.profile) })
    }
    items.push(
      null,
      { icon: X, label: '关闭当前标签', hint: 'Ctrl+W', run: () => closeTab(t) },
      {
        icon: CopyMinus,
        label: '关闭其他标签',
        disabled: !others.length,
        run: () => request(others),
      },
      null,
      {
        icon: ArrowLeftToLine,
        label: '关闭左侧标签',
        disabled: !left.length,
        run: () => request(left),
      },
      {
        icon: ArrowRightToLine,
        label: '关闭右侧标签',
        disabled: !right.length,
        run: () => request(right),
      },
      null,
    )
  }
  const allTargets = unpinnedAll.length ? unpinnedAll : tabs
  items.push({
    icon: Layers,
    label: unpinnedAll.length && unpinnedAll.length < tabs.length ? '关闭未固定标签' : '关闭全部标签',
    disabled: !allTargets.length,
    run: () => request(allTargets),
  })
  items.push(null, { icon: Rows3, label: wrap ? '单行显示标签' : '多行显示标签', run: toggle })
  return <ContextMenu menu={{ ...menu, title: t?.name || '工作台', items }} close={hide} />
}
