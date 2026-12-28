import { useState } from 'react'
import { Check, FolderOpen } from 'lucide-react'
import { Modal } from './Dialogs'
import type { GroupChange, Profile } from '../shared/types'
import { message } from './model'
export type GroupEdit =
  { op: 'move'; profile: Profile } | { op: 'create' | 'rename' | 'delete'; path: string }
export function GroupDialog({
  action,
  groups,
  profiles,
  apply,
  close,
}: {
  action: GroupEdit
  groups: string[]
  profiles: Profile[]
  apply: (change: GroupChange) => Promise<void>
  close: () => void
}) {
  const moving = action.op === 'move'
  const removing = action.op === 'delete'
  const current = moving ? action.profile.group || '我的连接' : action.path
  const parent = action.op === 'create' ? current : current.split('/').slice(0, -1).join('/')
  const [value, set] = useState(moving ? current : action.op === 'rename' ? current.split('/').at(-1)! : '')
  const [err, report] = useState('')
  const [busy, wait] = useState(false)
  const affected = profiles.filter((p) => p.group === current || p.group?.startsWith(current + '/')).length
  const title = {
    create: parent ? '新建子分组' : '新建分组',
    rename: '重命名分组',
    move: '移动到分组',
    delete: '删除分组',
  }[action.op]
  const path = parent ? parent + '/' + value : value
  async function save() {
    wait(true)
    report('')
    try {
      if (!moving && !removing && value.includes('/'))
        throw Error('分组名称中不能使用 /，可在目录右键新建子分组')
      switch (action.op) {
        case 'create':
          await apply({ op: 'create', path })
          break
        case 'rename':
          await apply({ op: 'rename', path: current, to: path })
          break
        case 'delete':
          await apply({ op: 'delete', path: current })
          break
        case 'move':
          await apply({ op: 'move', id: action.profile.id, to: value })
          break
      }
      close()
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal small title={title} close={close} busy={busy}>
      <form
        className="group-dialog"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <fieldset disabled={busy}>
          {removing ? (
            <p className="field-path">
              删除「{current}」及其子分组？
              {affected
                ? '其中的 ' + affected + ' 个连接会移到「未分组」，当前会话保持不变。'
                : '连接配置不会被删除。'}
            </p>
          ) : (
            <>
              <p className="field-path">
                <FolderOpen size={14} /> {moving ? action.profile.name : parent || '连接管理'}
              </p>
              <label>
                {moving ? '目标分组' : '分组名称'}
                <input
                  aria-label={moving ? '目标分组' : '分组名称'}
                  autoFocus
                  value={value}
                  list={moving ? 'group-options' : undefined}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => set(e.target.value)}
                  placeholder={moving ? '选择已有分组或填写新路径' : '输入名称'}
                />
                {moving && (
                  <datalist id="group-options">
                    {groups.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                )}
              </label>
              {moving && <p>输入新路径也可创建分组，使用 / 分隔层级。</p>}
            </>
          )}
          {err && <div className="error">{err}</div>}
          <footer>
            <div className="grow" />
            <button type="button" onClick={close}>
              取消
            </button>
            <button
              type="submit"
              className={removing ? 'danger' : 'primary'}
              disabled={
                !removing &&
                (!value.trim() ||
                  ((moving ? value : action.op === 'rename' ? path : '') === current &&
                    action.op !== 'create'))
              }
            >
              <Check />
              {removing ? '确认删除' : moving ? '确认移动' : '保存'}
            </button>
          </footer>
        </fieldset>
      </form>
    </Modal>
  )
}

export function orderGroups(paths: string[]) {
  const children = new Map<string, string[]>()
  for (const path of paths) {
    const parent = path.split('/').slice(0, -1).join('/')
    const nodes = children.get(parent) || []
    nodes.push(path)
    children.set(parent, nodes)
  }
  const result: string[] = []
  function visit(parent: string) {
    for (const child of children.get(parent) || []) {
      result.push(child)
      visit(child)
    }
  }
  visit('')
  return result
}
