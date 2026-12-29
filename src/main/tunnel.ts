import { createServer, type Socket, isIP } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Profile } from '../shared/types'
import { openSsh, type SshOptions, type SshSession } from './ssh'

export interface Tunnel {
  path: string
  close(): void
  failure(): string | undefined
}

export function inlineGateway(target: Profile, sshPassword?: string): Profile {
  const t = target.sshTunnel
  if (!t) throw Error('缺少自定义 SSH 隧道配置')
  return {
    id: target.id + '::ssh',
    name: target.name + ' (SSH 隧道)',
    kind: 'ssh',
    host: t.host,
    port: t.port,
    user: t.user,
    password: sshPassword !== undefined ? sshPassword : t.password,
    keyFile: t.keyFile,
    database: '',
    tls: false,
  }
}

// Each DB owns its SSH session. A process-local pipe bridges the worker and ssh2.
// No TCP listener, address supplied by the peer, or fallback to a direct connection.
export async function openTunnel(
  target: Profile,
  gateway: Profile,
  options: Omit<SshOptions, 'onData'>,
): Promise<Tunnel> {
  const validExisting = !!target.sshId && gateway.id === target.sshId
  const validInline =
    !!target.sshTunnel &&
    gateway.id === target.id + '::ssh' &&
    gateway.host === target.sshTunnel.host &&
    gateway.port === target.sshTunnel.port &&
    gateway.user === target.sshTunnel.user &&
    gateway.keyFile === target.sshTunnel.keyFile
  if (
    gateway.kind !== 'ssh' ||
    (!validExisting && !validInline) ||
    !['mysql', 'es', 'redis'].includes(target.kind)
  )
    throw Error('无效的数据库跳板')
  const host = target.host.replace(/^\[(.*)\]$/, '$1')
  if (
    !host ||
    /[\s/?#@\\%\[\]\x00]/.test(host) ||
    (host.includes(':') && !isIP(host)) ||
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65535
  )
    throw Error('请检查数据库主机和端口')
  const peers = new Set<Socket>()
  let closed = false
  let failure: string | undefined
  let ssh: SshSession | undefined
  let folder: string | undefined
  const server = createServer((socket) => {
    if (closed || !ssh) {
      socket.destroy()
      return
    }
    peers.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => peers.delete(socket))
    const timeout = setTimeout(() => {
      failure = '跳板连接数据库超时'
      socket.destroy()
    }, 8000)
    ssh.database(host, target.port).then(
      (channel) => {
        clearTimeout(timeout)
        if (socket.destroyed || closed) {
          channel.close()
          return
        }
        failure = undefined
        channel.once('close', () => socket.destroy())
        socket.once('close', () => channel.close())
        socket.pipe(channel).pipe(socket)
      },
      (e) => {
        clearTimeout(timeout)
        failure = 'SSH 跳板无法访问 ' + host + ':' + target.port + ' · ' + e.message
        socket.destroy()
      },
    )
  })
  function close() {
    if (closed) return
    closed = true
    for (const socket of peers) socket.destroy()
    server.close(() => {
      if (folder) void rmdir(folder).catch(() => {})
    })
    ssh?.close()
  }
  function lost(reason: string) {
    if (closed) return
    failure = 'SSH 隧道中断 · ' + reason
    close()
    options.onClose(failure)
  }
  try {
    ssh = await openSsh(gateway, { ...options, onData() {}, onClose: lost })
    const path =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\querypier-' + randomUUID()
        : join((folder = await mkdtemp(join(tmpdir(), 'qp-'))), 'db.sock')
    if (closed) throw Error(failure)
    server.on('error', (e) => lost(e.message))
    server.maxConnections = 8
    server.listen({ path, exclusive: true })
    await once(server, 'listening')
    if (closed) throw Error(failure)
    return { path, close, failure: () => failure }
  } catch (e) {
    close()
    throw e
  }
}
