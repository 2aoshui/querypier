import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { lstat, readdir, realpath } from 'node:fs/promises'
import type { DirectoryListing, RemoteFile, TransferRequest, TransferReport } from '../shared/types'
import type { SshSession } from './ssh'
import { leaf, remotePath } from './ssh-files'

type Dialogs = {
  folder: (title: string) => Promise<string | undefined>
  save: (filename: string) => Promise<string | undefined>
  open: () => Promise<string[]>
}
export interface TransferProgress {
  taskId: string
  termId: string
  current: number
  total: number
  name: string
  done?: boolean
}
interface BoundRoot {
  session: SshSession
  termId: string
  path: string
}
function localName(value: string) {
  const name = leaf(value)
  // A remote name must not become a path, device, alternate data stream or alias on Windows.
  if (/[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    throw Error('文件名无法用于本地目录，请单独另存为')
  return name
}
function scopeId(termId?: string) {
  return typeof termId === 'string' && termId.trim() ? termId : 'default'
}
export class TransferManager {
  private roots = new Map<string, BoundRoot>()
  private scopeRoots = new WeakMap<SshSession, Map<string, string>>()
  private pending = new WeakMap<SshSession, Set<string>>()
  constructor(private dialogs: Dialogs) {}

  releaseTerminal(session: SshSession, termId?: string) {
    const scope = scopeId(termId)
    const map = this.scopeRoots.get(session)
    if (!map) return
    const existing = map.get(scope)
    if (existing) {
      this.roots.delete(existing)
      map.delete(scope)
    }
  }

  releaseSession(session: SshSession) {
    const map = this.scopeRoots.get(session)
    if (map) {
      for (const id of map.values()) this.roots.delete(id)
      map.clear()
      this.scopeRoots.delete(session)
    }
    this.pending.delete(session)
  }

  private resolveRoot(session: SshSession, termId: string, rootId?: string) {
    if (!rootId) throw Error('请先选择本地目录')
    const bound = this.roots.get(rootId)
    if (!bound || bound.session !== session || bound.termId !== termId) {
      throw Error('本地目录已失效或不属于当前终端，请重新选择本地目录')
    }
    return bound.path
  }

  private async folder(session: SshSession, termId: string, parts: string[], rootId?: string) {
    let dir = this.resolveRoot(session, termId, rootId)
    for (const part of parts) {
      const child = join(dir, localName(part))
      const info = await lstat(child)
      if (info.isSymbolicLink() || !info.isDirectory()) throw Error('本地双栏仅支持普通目录')
      dir = child
    }
    if ((await realpath(dir)) !== dir) throw Error('本地路径已变化，请重新选择')
    return dir
  }

  async list(
    session: SshSession,
    parts?: string[],
    termId?: string,
    rootId?: string,
  ): Promise<DirectoryListing | undefined> {
    const scope = scopeId(termId)
    const selected = parts === undefined ? await this.dialogs.folder('选择双栏中的本地目录') : undefined
    if (parts === undefined && !selected) return
    const path = selected ? await realpath(selected) : await this.folder(session, scope, parts!, rootId)
    const names = await readdir(path)
    const files: RemoteFile[] = []
    for (let i = 0; i < names.length; i += 32) {
      await Promise.all(
        names.slice(i, i + 32).map(async (name) => {
          const stat = await lstat(join(path, name)).catch(() => undefined)
          if (!stat) return
          const type = stat.isSymbolicLink()
            ? 'link'
            : stat.isDirectory()
              ? 'directory'
              : stat.isFile()
                ? 'file'
                : 'special'
          files.push({ name, type, size: stat.size, mtime: Math.floor(stat.mtimeMs / 1000) })
        }),
      )
    }
    let activeRootId = rootId
    if (selected) {
      this.releaseTerminal(session, scope)
      activeRootId = randomUUID()
      this.roots.set(activeRootId, { session, termId: scope, path })
      let map = this.scopeRoots.get(session)
      if (!map) {
        map = new Map()
        this.scopeRoots.set(session, map)
      }
      map.set(scope, activeRootId)
    }
    return { path, files, rootId: activeRootId }
  }

  async run(
    session: SshSession,
    job: TransferRequest,
    progress: (event: TransferProgress) => void,
  ): Promise<TransferReport | undefined> {
    const termId = scopeId(job.termId)
    const taskId = typeof job.taskId === 'string' && job.taskId.trim() ? job.taskId : randomUUID()
    let active = this.pending.get(session)
    if (!active) {
      active = new Set()
      this.pending.set(session, active)
    }
    if (active.has(termId)) throw Error('当前终端还有文件正在传输')
    active.add(termId)
    let started = false
    let total = 0
    try {
      const { directory, direction, names, local, rootId } = job
      if (direction !== 'up' && direction !== 'down') throw Error('传输方向无效')
      if (!Array.isArray(names) || new Set(names).size !== names.length) throw Error('文件列表无效')
      const base = local ? await this.folder(session, termId, local, rootId) : undefined
      const uploading = direction === 'up'
      const jobs: { name: string; source: string; target: string; run: () => Promise<string> }[] = []
      if (uploading) {
        // Without the dual pane only native dialog selections may be read.
        const chosen = base ? names.map((name) => join(base, localName(name))) : await this.dialogs.open()
        for (const source of chosen) {
          const name = basename(source)
          const target = remotePath(directory, name)
          jobs.push({
            name,
            source,
            target,
            async run() {
              const info = await lstat(source)
              if (!info.isFile() || info.isSymbolicLink()) throw Error('请选择普通文件')
              await session.upload(source, target)
              return name
            },
          })
        }
      } else {
        const dest = base ?? (names.length > 1 ? await this.dialogs.folder('选择保存目录') : undefined)
        if (!dest && names.length > 1) return
        for (const name of names) {
          const source = remotePath(directory, name)
          const saveAs = dest
            ? undefined
            : await this.dialogs.save(name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'))
          if (!dest && !saveAs) return
          const target = saveAs ?? join(dest!, localName(name))
          jobs.push({
            name,
            source,
            target,
            async run() {
              await session.download(source, target)
              return basename(target)
            },
          })
        }
      }
      if (!jobs.length) return
      started = true
      total = jobs.length
      const report: TransferReport = { taskId, saved: [], errors: [] }
      for (const [i, task] of jobs.entries()) {
        progress({ taskId, termId, current: i + 1, total: jobs.length, name: task.name })
        try {
          report.saved.push(await task.run())
        } catch (e) {
          report.errors.push(task.name + ' · ' + (e instanceof Error ? e.message : String(e)))
        }
      }
      return report
    } finally {
      active.delete(termId)
      if (started) progress({ taskId, termId, current: total, total, name: '', done: true })
    }
  }
}
