import { useState } from 'react'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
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
import type { Profile } from '../shared/types'
import { Modal } from './Dialogs'
import { ContextMenu, type MenuState } from './ContextMenu'

export type TabAction = { x: number; y: number; id?: string }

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
  disconnect: (id: string) => Promise<void>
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
  async function finish(save: boolean) {
    if (busy) return
    wait(true)
    report('')
    try {
      if (save)
        for (const tab of unsaved) {
          if (!(await savers.get(tab.id)?.())) {
            report('「' + tab.name + '」尚未保存，未关闭任何标签。')
            return
          }
        }
      for (const id of disconnectIds) await disconnect(id)
      for (const tab of shells) {
        if (!disconnectIds.has(tab.profile.id)) await closeShell(tab)
      }
      removeTabs(targets)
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
            <button className="danger-text" disabled={busy} onClick={() => finish(false)}>
              放弃更改并关闭
            </button>
          )}
          <div className="grow" />
          <button disabled={busy} onClick={() => stage([])}>
            取消
          </button>
          <button className="primary" disabled={busy} onClick={() => finish(!!unsaved.length)}>
            {unsaved.length ? (
              <>
                <Save />
                保存并关闭
              </>
            ) : (
              '确认关闭'
            )}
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
