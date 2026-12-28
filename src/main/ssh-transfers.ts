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
function localName(value: string) {
  const name = leaf(value)
  // A remote name must not become a path, device, alternate data stream or alias on Windows.
  if (/[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    throw Error('文件名无法用于本地目录，请单独另存为')
  return name
}
export class TransferManager {
  private roots = new WeakMap<SshSession, string>()
  private pending = new WeakSet<SshSession>()
  constructor(private dialogs: Dialogs) {}
  private async folder(session: SshSession, parts: string[]) {
    let dir = this.roots.get(session)
    if (!dir) throw Error('请先选择本地目录')
    for (const part of parts) {
      const child = join(dir, localName(part))
      const info = await lstat(child)
      if (info.isSymbolicLink() || !info.isDirectory()) throw Error('本地双栏仅支持普通目录')
      dir = child
    }
    if ((await realpath(dir)) !== dir) throw Error('本地路径已变化，请重新选择')
    return dir
  }
  async list(session: SshSession, parts?: string[]): Promise<DirectoryListing | undefined> {
    const selected = parts === undefined ? await this.dialogs.folder('选择双栏中的本地目录') : undefined
    if (parts === undefined && !selected) return
    const path = selected ? await realpath(selected) : await this.folder(session, parts!)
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
    if (selected) this.roots.set(session, path)
    return { path, files }
  }
  async run(
    session: SshSession,
    job: TransferRequest,
    progress: (current: number, total: number, name: string) => void,
  ): Promise<TransferReport | undefined> {
    if (this.pending.has(session)) throw Error('当前会话还有文件正在传输')
    this.pending.add(session)
    try {
      const { directory, direction, names, local } = job
      if (direction !== 'up' && direction !== 'down') throw Error('传输方向无效')
      if (!Array.isArray(names) || new Set(names).size !== names.length) throw Error('文件列表无效')
      const base = local ? await this.folder(session, local) : undefined
      const uploading = direction === 'up'
      const jobs: { name: string; run: () => Promise<string> }[] = []
      if (uploading) {
        // Without the dual pane only native dialog selections may be read.
        const chosen = base ? names.map((name) => join(base, localName(name))) : await this.dialogs.open()
        for (const source of chosen) {
          const name = basename(source)
          jobs.push({
            name,
            async run() {
              const info = await lstat(source)
              if (!info.isFile() || info.isSymbolicLink()) throw Error('请选择普通文件')
              await session.upload(source, remotePath(directory, name))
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
          jobs.push({
            name,
            async run() {
              const target = saveAs ?? join(dest!, localName(name))
              await session.download(source, target)
              return basename(target)
            },
          })
        }
      }
      if (!jobs.length) return
      const report: TransferReport = { saved: [], errors: [] }
      for (const [i, task] of jobs.entries()) {
        progress(i + 1, jobs.length, task.name)
        try {
          report.saved.push(await task.run())
        } catch (e) {
          report.errors.push(task.name + ' · ' + (e instanceof Error ? e.message : String(e)))
        }
      }
      return report
    } finally {
      this.pending.delete(session)
    }
  }
}
