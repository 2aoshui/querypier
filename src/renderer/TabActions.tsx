import { useState } from 'react'
import { ArrowLeftToLine, ArrowRightToLine, CopyMinus, Rows3, Layers, Save, X } from 'lucide-react'
import { message, type Tab } from './model'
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
}) {
  const [batch, stage] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const targets = tabs.filter((tab) => batch.includes(tab.id))
  const unsaved = targets.filter((t) => t.dirty)
  const shells = targets.filter((t) => t.profile.kind === 'ssh')
  function request(items: Tab[]) {
    if (!items.some((t) => t.dirty || t.profile.kind === 'ssh')) return removeTabs(items)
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
      for (const tab of shells) await disconnect(tab.profile.id)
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
          {shells.length > 0 && '将断开 ' + shells.length + ' 个 SSH 会话，并中止其中的文件传输。'}
        </p>
        <div className="close-list">
          {targets.map((t) => (
            <div key={t.id}>
              <span>{t.profile.name === t.name ? t.name : t.profile.name + ' · ' + t.name}</span>
              <small>{t.dirty ? '未保存' : t.profile.kind === 'ssh' ? '断开 SSH' : ''}</small>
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
  const items: MenuState['items'] = []
  if (t)
    items.push(
      { icon: X, label: '关闭当前标签', hint: 'Ctrl+W', run: () => closeTab(t) },
      {
        icon: CopyMinus,
        label: '关闭其他标签',
        disabled: tabs.length < 2,
        run: () => request(tabs.filter((o) => o.id !== t.id)),
      },
      null,
      {
        icon: ArrowLeftToLine,
        label: '关闭左侧标签',
        disabled: i <= 0,
        run: () => request(tabs.slice(0, i)),
      },
      {
        icon: ArrowRightToLine,
        label: '关闭右侧标签',
        disabled: i >= tabs.length - 1,
        run: () => request(tabs.slice(i + 1)),
      },
      null,
    )
  items.push({ icon: Layers, label: '关闭全部标签', disabled: !tabs.length, run: () => request(tabs) })
  items.push(null, { icon: Rows3, label: wrap ? '单行显示标签' : '多行显示标签', run: toggle })
  return <ContextMenu menu={{ ...menu, title: t?.name || '工作台', items }} close={hide} />
}
