import { createHash, randomUUID } from 'node:crypto'
import type { Client, SFTPWrapper, Stats } from 'ssh2'
import { remotePath, request, withSftp } from './ssh-files'
import type { RemoteText } from '../shared/types'

const maximum = 2 * 1024 * 1024
const tailSize = 64 * 1024
const chunkSize = 28 * 1024
const maxInFlight = 6
const conflict = '远程文件已变化，已停止保存。请先复制草稿，再重新加载。'
const unsupported = '仅支持 UTF-8 文本文件，二进制或其他编码请下载查看。'
const stat = (s: SFTPWrapper, path: string) => request<Stats>((done) => s.lstat(path, done))
const finish = (s: SFTPWrapper, h: Buffer) => request<void>((done) => s.close(h, done))
function version(info: Stats, data: Buffer) {
  return createHash('sha256')
    .update(JSON.stringify([info.mode, info.uid, info.gid, info.mtime, info.size]))
    .update(data)
    .digest('hex')
}

export async function readChunks(
  s: Pick<SFTPWrapper, 'read'>,
  handle: Buffer,
  data: Buffer,
  start: number,
  concurrency = maxInFlight,
): Promise<void> {
  if (!data.length) return
  const chunks: { offset: number; length: number }[] = []
  for (let offset = 0; offset < data.length; offset += chunkSize) {
    chunks.push({ offset, length: Math.min(chunkSize, data.length - offset) })
  }
  let next = 0
  let firstError: unknown
  const workers = Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
    while (!firstError) {
      const idx = next++
      if (idx >= chunks.length) return
      const { offset, length } = chunks[idx]
      let got = 0
      try {
        while (got < length && !firstError) {
          const n = await request<number>((done) =>
            s.read(handle, data, offset + got, length - got, start + offset + got, done),
          )
          if (!n) throw Error('读取时文件被截断，请重新加载')
          got += n
        }
      } catch (error) {
        if (!firstError) firstError = error
        return
      }
    }
  })
  await Promise.all(workers)
  if (firstError) throw firstError
}

export async function writeChunks(
  s: Pick<SFTPWrapper, 'write'>,
  handle: Buffer,
  bytes: Buffer,
  concurrency = maxInFlight,
): Promise<void> {
  if (!bytes.length) return
  const chunks: { at: number; length: number }[] = []
  for (let at = 0; at < bytes.length; at += chunkSize) {
    chunks.push({ at, length: Math.min(chunkSize, bytes.length - at) })
  }
  let next = 0
  let firstError: unknown
  const workers = Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
    while (!firstError) {
      const idx = next++
      if (idx >= chunks.length) return
      const { at, length } = chunks[idx]
      try {
        await request<void>((done) => s.write(handle, bytes, at, length, at, done))
      } catch (error) {
        if (!firstError) firstError = error
        return
      }
    }
  })
  await Promise.all(workers)
  if (firstError) throw firstError
}

async function read(s: SFTPWrapper, path: string, tail: boolean) {
  const info = await stat(s, path)
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 0)
    throw Error('仅可查看普通文件，不跟随符号链接')
  if (!tail && info.size > maximum)
    throw Error('单文件编辑上限为 2 MiB，可使用实时追踪查看末尾或下载完整文件。')
  const start = tail ? Math.max(0, info.size - tailSize) : 0
  const data = Buffer.alloc(info.size - start)
  const h = await request<Buffer>((done) => s.open(path, 'r', done))
  try {
    await readChunks(s, h, data, start)
  } finally {
    await finish(s, h)
  }
  if (data.includes(0)) throw Error(unsupported)
  let pos = 0
  if (start) while (pos < 3 && (data[pos] & 0xc0) === 0x80) pos++
  let text: string
  try {
    // A live log may end partway through a UTF-8 code point.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(pos), {
      stream: tail,
    })
  } catch {
    throw Error(unsupported)
  }
  const file: RemoteText = {
    text,
    version: version(info, data),
    size: info.size,
    mtime: info.mtime,
    partial: start > 0,
  }
  return { file, info }
}

export function textOperations(client: Client) {
  const saving = new Set<string>()
  return {
    readRemote(dir: string, name: string, tail: boolean) {
      const path = remotePath(dir, name)
      return withSftp(client, async (s) => (await read(s, path, tail)).file, 30000)
    },
    async saveRemote(dir: string, name: string, text: string, expected: string): Promise<RemoteText> {
      const path = remotePath(dir, name)
      if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > maximum)
        throw Error('请输入 2 MiB 以内的 UTF-8 文本')
      if (!expected || saving.has(path)) throw Error('请等待保存完成或重新加载文件')
      const bytes = Buffer.from(text)
      if (bytes.toString('utf8') !== text) throw Error(unsupported)
      saving.add(path)
      try {
        return await withSftp(
          client,
          async (s) => {
            const { info, file } = await read(s, path, false)
            if (file.version !== expected) throw Error(conflict)
            if (info.mode & 0o7000) throw Error('带特殊权限位的文件只可查看')
            if (file.text === text) return file
            const temp = remotePath(dir, '.querypier-' + randomUUID() + '.tmp')
            // Never truncate the original. Stage an exclusive sibling and verify
            // the original again immediately before server-side replacement.
            const h = await request<Buffer>((done) => s.open(temp, 'wx', 0o600, done))
            let replaced = false
            try {
              try {
                await writeChunks(s, h, bytes)
              } finally {
                await finish(s, h)
              }
              const staged = await stat(s, temp)
              if (staged.size !== bytes.length) throw Error('远程暂存文件大小不符')
              if (staged.uid !== info.uid || staged.gid !== info.gid)
                await request<void>((done) => s.chown(temp, info.uid, info.gid, done))
              if ((staged.mode & 0o777) !== (info.mode & 0o777))
                await request<void>((done) => s.chmod(temp, info.mode & 0o777, done))
              const verified = await stat(s, temp)
              if (
                verified.uid !== info.uid ||
                verified.gid !== info.gid ||
                (verified.mode & 0o7777) !== (info.mode & 0o7777)
              )
                throw Error('无法保留文件权限或所属用户，已取消保存')
              if ((await read(s, path, false)).file.version !== expected) throw Error(conflict)
              await request<void>((done) => {
                try {
                  s.ext_openssh_rename(temp, path, done)
                } catch (e) {
                  if (!/does not support this extended request/.test(String(e))) throw e
                  s.rename(temp, path, (err) =>
                    done(err ? Error('服务器不支持安全替换，请复制草稿或下载文件') : undefined),
                  )
                }
              })
              replaced = true
              return {
                text,
                size: bytes.length,
                mtime: verified.mtime,
                partial: false,
                version: version(verified, bytes),
              }
            } finally {
              if (!replaced) await request<void>((done) => s.unlink(temp, done)).catch(() => {})
            }
          },
          90000,
        )
      } finally {
        saving.delete(path)
      }
    },
  }
}
