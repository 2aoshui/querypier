import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GroupChange, Profile } from '../shared/types'

export function groupName(input: string) {
  const parts = input.split('/').map((v) => v.trim())
  if (parts.some((n) => !n || n === '.' || n === '..' || /[\x00-\x1f]/.test(n)))
    throw Error('请输入有效的分组名，使用 / 分隔层级')
  return parts.join('/')
}
const belongs = (path: string, root: string) => path === root || path.startsWith(root + '/')
function parents(path: string) {
  const parts = path.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}
type Layout = { paths: string[]; assignments: Record<string, string>; order?: string[] }

// Keep the tree independent of credentials, including the locations of the built-in samples.
export class Groups {
  private path: string
  private tree: Layout
  constructor(dir: string) {
    this.path = join(dir, 'connection-groups.json')
    this.tree = existsSync(this.path)
      ? JSON.parse(readFileSync(this.path, 'utf8'))
      : { paths: [], assignments: {} }
    if (!Array.isArray(this.tree.paths) || !this.tree.assignments) throw Error('连接分组配置无效')
    if (!Array.isArray(this.tree.order)) delete this.tree.order
  }
  display(profiles: Profile[]) {
    const list = profiles.map((p) => ({ ...p, group: this.tree.assignments[p.id] || p.group || '我的连接' }))
    const { order } = this.tree
    if (!order?.length) return list
    const rank = new Map(order.map((id, i) => [id, i]))
    return list.sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length))
  }
  paths(profiles: Profile[]) {
    return [...new Set([...this.tree.paths, ...this.display(profiles).map((p) => p.group)].flatMap(parents))]
  }
  change(profiles: Profile[], action: GroupChange) {
    const list = this.display(profiles)
    if (action.op === 'reorder') {
      const source = list.find((p) => p.id === action.id)
      const target = list.find((p) => p.id === action.targetId)
      if (!source || !target) throw Error('找不到该连接')
      if (source.group !== target.group) throw Error('只能在同一分组内调整顺序')
      if (action.position !== 'before' && action.position !== 'after') throw Error('无效的插入位置')
      if (source === target) return
      const ids = list.filter((p) => p.group === source.group).map((p) => p.id)
      const from = ids.indexOf(source.id)
      ids.splice(from, 1)
      const to = ids.indexOf(target.id) + (action.position === 'after' ? 1 : 0)
      if (from === to) return
      ids.splice(to, 0, source.id)
      // Only replace this group's slots in the flat list shared with the home screen.
      let i = 0
      const order = list.map((p) => (p.group === source.group ? ids[i++] : p.id))
      return this.write({ ...this.tree, order })
    }
    let paths = this.paths(profiles)
    const assignments = Object.fromEntries(list.map((p) => [p.id, p.group]))
    if (action.op === 'move') {
      if (!list.some((p) => p.id === action.id)) throw Error('找不到该连接')
      const to = groupName(action.to)
      paths.push(to)
      assignments[action.id] = to
    } else {
      const path = groupName(action.path)
      if (action.op === 'create') {
        if (paths.includes(path)) throw Error('该分组已存在')
        paths.push(path)
      } else {
        if (!paths.includes(path)) throw Error('分组已变更，请刷新')
        const to = action.op === 'rename' ? groupName(action.to) : '未分组'
        if (action.op === 'rename' && (paths.includes(to) || belongs(to, path)))
          throw Error('分组名称重复或位置无效')
        const replace = (name: string) =>
          !belongs(name, path) ? name : action.op === 'delete' ? to : to + name.slice(path.length)
        paths = action.op === 'delete' ? paths.filter((n) => !belongs(n, path)) : paths.map(replace)
        for (const p of list) assignments[p.id] = replace(p.group)
      }
    }
    this.write({
      ...this.tree,
      paths: [...new Set([...paths, ...Object.values(assignments)].flatMap(parents))],
      assignments,
    })
  }
  // An explicit edit in the connection dialog replaces its previous tree override.
  forget(id: string, remaining?: Profile[]) {
    const hadAssignment = Object.hasOwn(this.tree.assignments, id)
    const assignments = { ...this.tree.assignments }
    delete assignments[id]
    let paths = this.tree.paths
    if (remaining && paths.includes('未分组')) {
      const stillHasUngrouped = remaining.some((p) => {
        const group = assignments[p.id] || p.group || '我的连接'
        return belongs(group, '未分组')
      })
      if (!stillHasUngrouped) {
        paths = paths.filter((n) => !belongs(n, '未分组'))
      }
    }
    const order = remaining ? this.tree.order?.filter((key) => key !== id) : this.tree.order
    if (!hadAssignment && paths === this.tree.paths && order?.length === this.tree.order?.length) return
    this.write({ paths, assignments, order })
  }
  private write(next: Layout) {
    writeFileSync(this.path + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(this.path + '.tmp', this.path)
    this.tree = next
  }
}
