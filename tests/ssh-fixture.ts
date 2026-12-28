import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { Server, utils, type SFTPWrapper } from 'ssh2'
import type { Profile } from '../src/shared/types'
// A loopback-only SSH server with an in-memory SFTP subsystem. No system accounts or shell.
function serveFile(sftp: SFTPWrapper, files: Map<string, Buffer>, reads: string[]) {
  const { OPEN_MODE, STATUS_CODE } = utils.sftp
  const attrs = { mode: 0o100600, size: 0, mtime: 12345, atime: 12345, uid: 1, gid: 1 }
  let listed = false
  sftp.on('REALPATH', (id) => sftp.name(id, [{ filename: '/demo', longname: '', attrs }]))
  sftp.on('OPENDIR', (id, path) => sftp.handle(id, Buffer.from(path)))
  sftp.on('READDIR', (id) => {
    if (listed) return sftp.status(id, STATUS_CODE.EOF)
    listed = true
    sftp.name(
      id,
      [...files]
        .filter(([path]) => path.startsWith('/demo/'))
        .map(([path, data]) => ({
          filename: path.slice('/demo/'.length),
          longname: '',
          attrs: { ...attrs, size: data.length },
        })),
    )
  })
  sftp.on('OPEN', (id, path, flags) => {
    if (flags & OPEN_MODE.WRITE) {
      if (!(flags & OPEN_MODE.EXCL) || files.has(path)) return sftp.status(id, STATUS_CODE.FAILURE)
      files.set(path, Buffer.alloc(0))
    }
    if (!files.has(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
    sftp.handle(id, Buffer.from(path))
  })
  sftp.on('WRITE', (id, handle, offset, data) => {
    const file = files.get(handle.toString())!
    if (file.length !== offset) return sftp.status(id, STATUS_CODE.FAILURE)
    files.set(handle.toString(), Buffer.concat([file, data]))
    sftp.status(id, STATUS_CODE.OK)
  })
  sftp.on('READ', (id, handle, offset, length) => {
    const path = handle.toString()
    reads.push(path)
    const data = files.get(path)!.subarray(offset, offset + length)
    if (path === '/proc/stat') files.set(path, Buffer.from('cpu  120 0 10 760 20 0 0 0 5 0\n'))
    if (data.length) sftp.data(id, data)
    else sftp.status(id, STATUS_CODE.EOF)
  })
  sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK))
}

export async function fixture(t: TestContext, publicKey?: string) {
  const dataDir = await mkdtemp(join(tmpdir(), 'querypier-ssh-'))
  const files = new Map<string, Buffer>()
  const reads: string[] = []
  const dimensions: number[][] = []
  // Only endpoints explicitly registered by the test can be reached.
  const databases = new Map<number, number>()
  const forwards: string[] = []
  const key = publicKey && utils.parseKey(publicKey)
  if (key instanceof Error) throw key
  const host = utils.generateKeyPairSync('ed25519')
  const pub = utils.parseKey(host.public)
  if (pub instanceof Error) throw pub
  const fingerprint =
    'SHA256:' + createHash('sha256').update(pub.getPublicSSH()).digest('base64').replace(/=+$/, '')
  const connected = new Set<() => void>()
  const dropConnections = () => {
    for (const close of connected) close()
  }
  const server = new Server({ hostKeys: [host.private] }, (connection) => {
    const disconnect = () => {
      connection.end()
    }
    connected.add(disconnect)
    connection.on('close', () => connected.delete(disconnect))
    connection.on('error', () => {}) // The host pin rejection cases close during handshake.
    connection.on('authentication', (ctx) => {
      if (!key && ctx.method === 'password' && ctx.password === 'local-test') return ctx.accept()
      if (
        key &&
        ctx.method === 'publickey' &&
        key.getPublicSSH().equals(ctx.key.data) &&
        (!ctx.signature || (ctx.blob && key.verify(ctx.blob, ctx.signature) === true))
      )
        return ctx.accept()
      ctx.reject()
    })
    connection.on('tcpip', (accept, reject, info) => {
      forwards.push(info.destIP + ':' + info.destPort)
      const port = databases.get(info.destPort)
      if (!port || info.destIP !== 'db.invalid') return reject()
      const ch = accept()
      const local = connect(port, '127.0.0.1')
      local.on('error', () => ch.close())
      ch.on('error', () => local.destroy())
      local.once('close', () => ch.close())
      ch.once('close', () => local.destroy())
      ch.pipe(local).pipe(ch)
    })
    connection.on('session', (accept) => {
      const session = accept()
      session.on('pty', (allow, _reject, info) => {
        dimensions.push([info.cols, info.rows])
        allow()
      })
      session.on('window-change', (_allow, _reject, info) => dimensions.push([info.cols, info.rows]))
      session.on('shell', (start) => {
        const channel = start()
        channel.on('data', (data: Buffer) => {
          channel.write(data.subarray(0, 1))
          channel.write(data.subarray(1))
        })
      })
      session.on('sftp', (start) => serveFile(start(), files, reads))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 })
  })
  const address = server.address()
  assert(address && typeof address !== 'string')
  const profile: Profile = {
    id: 'test',
    name: 'test',
    host: '127.0.0.1',
    port: address.port,
    kind: 'ssh',
    user: 'test',
    password: 'local-test',
    database: '',
    tls: false,
  }
  const options = {
    dataDir,
    confirmHost: async (fingerprint: string) => {
      assert.match(fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/)
      return true
    },
    onData: (_text: string) => {},
    onClose: (_reason: string) => {},
  }
  return { profile, options, dimensions, files, reads, fingerprint, databases, forwards, dropConnections }
}
