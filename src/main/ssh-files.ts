import { createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import type { Client, FileEntryWithStats, SFTPWrapper } from 'ssh2'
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

export function fileOperations(client: Client): Pick<SshSession, 'list' | 'upload' | 'download'> {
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
            .map(({ filename, attrs }) => ({
              name: filename,
              directory: attrs.isDirectory(),
              size: attrs.size,
              mtime: attrs.mtime,
            }))
            .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
          return { path: absolute, files }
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
