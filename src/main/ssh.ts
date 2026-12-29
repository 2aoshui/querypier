import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, type ClientChannel, type HostVerifier } from 'ssh2'
import type { Profile, FileChange, DirectoryListing, Usage } from '../shared/types'
import { textOperations } from './ssh-text'
import { fileOperations } from './ssh-files'
import { linuxMonitor } from './ssh-monitor'

export interface SshOptions {
  dataDir: string
  confirmHost: (fingerprint: string) => Promise<boolean>
  onData: (data: string, termId: string) => void
  onClose: (reason: string) => void
  onShellClose?: (termId: string, reason: string) => void
}

export interface SshSession extends ReturnType<typeof textOperations> {
  database(host: string, port: number): Promise<ClientChannel>
  start(cols: number, rows: number, termId?: string): Promise<void>
  writable(termId?: string): boolean
  write(text: string, termId?: string): void
  resize(cols: number, rows: number, termId?: string): void
  closeShell(termId?: string): void
  monitor(): Promise<Usage>
  list(path: string): Promise<DirectoryListing>
  changeFile(directory: string, change: FileChange): Promise<void>
  upload(localPath: string, remotePath: string): Promise<void>
  download(remotePath: string, localPath: string): Promise<void>
  close(): void
}

// One exclusive-create file per endpoint prevents two first connections overwriting each other's pin.
async function checkHost(profile: Profile, key: Buffer, options: SshOptions, active: () => boolean) {
  const host = profile.host.toLowerCase()
  const port = profile.port
  const id = createHash('sha256')
    .update(JSON.stringify([host, port]))
    .digest('hex')
  const dir = join(options.dataDir, 'known-hosts')
  const file = join(dir, id + '.json')
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')

  async function checkPin() {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    if (saved?.host !== host || saved.port !== port || saved.fingerprint !== fingerprint) {
      throw new Error(
        `SSH 主机密钥已变化，已停止连接。请向管理员核实 ${host}:${port} 的指纹 ${fingerprint}。记录文件 ${file}`,
      )
    }
  }

  try {
    return await checkPin()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (!(await options.confirmHost(fingerprint))) throw new Error('已取消信任 SSH 主机')
  if (!active()) return
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await writeFile(file, JSON.stringify({ host, port, fingerprint }), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    await checkPin()
  }
}

function dimension(value: number, fallback: number) {
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : fallback
}

const DEFAULT_TERM = 'default'

export async function openSsh(profile: Profile, options: SshOptions): Promise<SshSession> {
  if (profile.kind !== 'ssh' || !profile.host || !profile.user) throw new Error('请填写 SSH 主机和用户名')
  let credentials
  if (profile.keyFile) {
    const info = await stat(profile.keyFile)
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error('请选择小于 1 MiB 的私钥文件')
    credentials = { privateKey: await readFile(profile.keyFile), passphrase: profile.password }
  } else {
    credentials = { password: profile.password }
  }

  const client = new Client()
  const channels = new Map<string, ClientChannel>()
  const openings = new Map<string, Promise<void>>()
  let closed = false
  let ready = false
  let verificationError: Error | undefined
  const close = (reason = 'SSH 已断开') => {
    if (closed) return
    closed = true
    channels.clear()
    openings.clear()
    client.end()
    if (ready) options.onClose(reason)
  }

  const hostVerifier: HostVerifier = (key, verify) => {
    // ssh2 treats any non-undefined return as a synchronous decision.
    void checkHost(profile, key, options, () => !closed).then(
      () => {
        if (!closed) verify(true)
      },
      (error) => {
        verificationError = error
        if (!closed) verify(false)
      },
    )
  }

  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      const reason = verificationError ?? error
      if (!ready) reject(reason)
      close(reason.message)
    }
    client.on('error', fail)
    client.once('close', () => fail(new Error('SSH 连接已关闭')))
    client.once('ready', () => {
      ready = true
      resolve()
    })
    client.connect({
      host: profile.host,
      port: profile.port,
      username: profile.user,
      ...credentials,
      hostVerifier,
      readyTimeout: 60000,
      keepaliveInterval: 15000,
    })
  })

  return {
    ...fileOperations(client),
    ...textOperations(client),
    database(host, port) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(Error('SSH 跳板已断开'))
        client.forwardOut('127.0.0.1', 0, host, port, (error, ch) => {
          if (error) return reject(error)
          ch.on('error', () => ch.close())
          resolve(ch)
        })
      })
    },
    monitor: linuxMonitor(client),
    async start(cols, rows, termId = DEFAULT_TERM) {
      if (closed) throw new Error('SSH 连接已关闭')
      const existing = channels.get(termId)
      if (existing) return existing.setWindow(dimension(rows, 24), dimension(cols, 80), 0, 0)
      const pending = openings.get(termId)
      if (pending) return pending
      const opening = new Promise<void>((resolve, reject) => {
        const pty = { term: 'xterm-256color', cols: dimension(cols, 80), rows: dimension(rows, 24) }
        client.shell(pty, (error, channel) => {
          if (error) return reject(error)
          if (closed) {
            channel.close()
            return reject(new Error('SSH 连接已关闭'))
          }
          channels.set(termId, channel)
          const finishChannel = (reason: string) => {
            if (channels.get(termId) !== channel) return
            channels.delete(termId)
            if (closed) return
            if (options.onShellClose) options.onShellClose(termId, reason)
            else close(reason)
          }
          channel.on('error', (err: Error) => finishChannel(err.message))
          channel.once('close', () => finishChannel('远程终端已退出'))
          // Decode each stream separately, including UTF-8 sequences split across SSH packets.
          for (const output of [channel, channel.stderr]) {
            output.setEncoding('utf8')
            output.on('data', (text: string) => {
              if (!closed && channels.get(termId) === channel) options.onData(text, termId)
            })
          }
          resolve()
        })
      }).finally(() => {
        openings.delete(termId)
      })
      openings.set(termId, opening)
      return opening
    },
    writable: (termId = DEFAULT_TERM) => !closed && !!channels.get(termId)?.writable,
    write(text, termId = DEFAULT_TERM) {
      const ch = channels.get(termId)
      if (!closed && ch?.writable) ch.write(text)
    },
    resize(cols, rows, termId = DEFAULT_TERM) {
      if (!closed) channels.get(termId)?.setWindow(dimension(rows, 24), dimension(cols, 80), 0, 0)
    },
    closeShell(termId = DEFAULT_TERM) {
      const ch = channels.get(termId)
      if (!ch) return
      channels.delete(termId)
      try {
        ch.close()
      } catch {
        // Ignore close errors on an already closing channel.
      }
    },
    close: () => close(),
  }
}
