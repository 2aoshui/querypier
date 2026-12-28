import { createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { posix } from 'node:path'
import type { Client, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import type { RemoteFile } from '../shared/types'
import type { SshSession } from './ssh'

export function request<T>(start: (done: (error: Error | null | undefined, result: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    start((error, result) => (error ? reject(error) : resolve(result)))
  })
}

// Use a separate SFTP channel for each operation. A subsystem failure needn't close the PTY.
export async function withSftp<T>(
  client: Client,
  run: (sftp: SFTPWrapper) => Promise<T>,
  timeoutMs = 0,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let channel: SFTPWrapper | undefined
  let done = false
  try {
    return await new Promise<T>((resolve, reject) => {
      if (timeoutMs) timer = setTimeout(() => reject(new Error('SFTP 请求超时')), timeoutMs)
      client.sftp((error, sftp) => {
        if (error) return reject(error)
        sftp.on('error', reject)
        if (done) return sftp.end()
        channel = sftp
        sftp.once('close', () => reject(new Error('SFTP 连接已关闭')))
        void run(sftp).then(resolve, reject)
      })
    })
  } finally {
    done = true
    clearTimeout(timer)
    channel?.end()
  }
}

export function leaf(value: string) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value === '.' ||
    value === '..' ||
    /[/\\\x00-\x1f\x7f\uFFFD]/.test(value)
  )
    throw Error('文件名无效，请勿包含路径或控制字符')
  return value
}
export function remotePath(dir: string, name: string) {
  if (typeof dir !== 'string' || !dir.startsWith('/') || dir.includes('\0') || dir.split('/').includes('..'))
    throw Error('无效的远程目录')
  return posix.join(dir, leaf(name))
}
function entry(name: string, attrs: Stats): RemoteFile {
  const type = attrs.isDirectory()
    ? 'directory'
    : attrs.isSymbolicLink()
      ? 'link'
      : attrs.isFile()
        ? 'file'
        : 'special'
  return { name, type, size: attrs.size, mtime: attrs.mtime, mode: attrs.mode }
}

export function fileOperations(
  client: Client,
): Pick<SshSession, 'list' | 'changeFile' | 'upload' | 'download'> {
  return {
    list(path) {
      return withSftp(
        client,
        async (sftp) => {
          const absolute = await request<string>((done) => sftp.realpath(path || '.', done))
          const entries = await request<FileEntryWithStats[]>((done) => sftp.readdir(absolute, done))
          const files = entries
            .filter(
              ({ filename }) => filename && filename !== '.' && filename !== '..' && !/[\/\0]/.test(filename),
            )
            .map(({ filename, attrs }) => entry(filename, attrs))
            .sort(
              (a, b) =>
                Number(b.type === 'directory') - Number(a.type === 'directory') ||
                a.name.localeCompare(b.name),
            )
          return { path: absolute, files }
        },
        30000,
      )
    },

    changeFile(dir, change) {
      return withSftp(
        client,
        async (sftp) => {
          if (change.op === 'mkdir') {
            const path = remotePath(dir, change.name)
            return request<void>((done) => sftp.mkdir(path, { mode: 0o755 }, done))
          }
          const old = change.file
          const path = remotePath(dir, old.name)
          const current = entry(old.name, await request<Stats>((done) => sftp.lstat(path, done)))
          if (
            old.type !== current.type ||
            old.size !== current.size ||
            old.mtime !== current.mtime ||
            old.mode !== current.mode
          )
            throw Error('文件已变化，请刷新后重试')
          if (current.type === 'special') throw Error('不支持修改特殊文件')
          if (change.op === 'rename') {
            const dest = remotePath(dir, change.name)
            if (path === dest) throw Error('请填写新的名称')
            // Standard SFTP v3 RENAME does not request POSIX overwrite semantics.
            return request<void>((done) => sftp.rename(path, dest, done))
          }
          if (change.op !== 'delete') throw Error('无效的文件操作')
          if (current.type === 'directory')
            return request<void>((done) => sftp.rmdir(path, done)).catch((e) => {
              throw Error('只能删除空目录，请检查目录内容和权限。' + e.message)
            })
          return request<void>((done) => sftp.unlink(path, done))
        },
        30000,
      )
    },
    upload(localPath, remotePath) {
      return withSftp(client, async (sftp) => {
        const file = await open(localPath, 'r')
        try {
          if (!(await file.stat()).isFile()) throw new Error('请选择普通文件')
          // Request EXCL on OPEN itself so a competing upload cannot replace another file.
          const handle = await request<Buffer>((done) => sftp.open(remotePath, 'wx', 0o600, done)).catch(
            (error) => {
              throw new Error('无法新建远程文件，请检查是否重名或缺少权限。' + error.message)
            },
          )
          const target = sftp.createWriteStream(remotePath, { handle, autoClose: false })
          await pipeline(file.createReadStream(), target)
          await request<void>((done) => sftp.close(handle, done))
        } finally {
          await file.close()
        }
      })
    },

    download(remotePath, localPath) {
      return withSftp(client, async (sftp) => {
        const info = await request<Stats>((done) => sftp.lstat(remotePath, done))
        if (!info.isFile()) throw Error('仅支持下载普通文件')
        const handle = await request<Buffer>((done) => sftp.open(remotePath, 'r', done))
        const source = sftp.createReadStream(remotePath, { handle })
        const target = createWriteStream(localPath, { flags: 'wx', mode: 0o600 })
        try {
          await pipeline(source, target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw new Error('文件已存在，请选择新的文件名')
          throw error
        }
      })
    },
  }
}
