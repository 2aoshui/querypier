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
type Layout = { paths: string[]; assignments: Record<string, string> }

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
  }
  display(profiles: Profile[]) {
    return profiles.map((p) => ({ ...p, group: this.tree.assignments[p.id] || p.group || '我的连接' }))
  }
  paths(profiles: Profile[]) {
    return [...new Set([...this.tree.paths, ...this.display(profiles).map((p) => p.group)].flatMap(parents))]
  }
  change(profiles: Profile[], action: GroupChange) {
    const list = this.display(profiles)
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
    if (!hadAssignment && paths === this.tree.paths) return
    this.write({ paths, assignments })
  }
  private write(next: Layout) {
    writeFileSync(this.path + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(this.path + '.tmp', this.path)
    this.tree = next
  }
}
