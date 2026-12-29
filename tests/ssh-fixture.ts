import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import type { TestContext } from 'node:test'
import { Server, utils, type SFTPWrapper } from 'ssh2'
import type { Profile } from '../src/shared/types'
// A loopback-only SSH server with an in-memory SFTP subsystem. No system accounts or shell.
function serveFile(sftp: SFTPWrapper, files: Map<string, Buffer>, reads: string[], dirs: Set<string>) {
  const { OPEN_MODE, STATUS_CODE } = utils.sftp
  const attrs = { mode: 0o100600, size: 0, mtime: 12345, atime: 12345, uid: 1, gid: 1 }
  let listed = false
  const attributes = (path: string) =>
    dirs.has(path)
      ? { ...attrs, mode: 0o040755, mtime: 1760000000 }
      : {
          ...attrs,
          size: files.get(path)?.length || 0,
          mtime: path === '/demo/例子.bin' ? 12345 : 1760247180,
          mode: path.endsWith('.sh') ? 0o100755 : 0o100600,
        }
  const exists = (path: string) => files.has(path) || dirs.has(path)
  sftp.on('REALPATH', (id, path) => {
    const absolute = posix.resolve('/demo', path)
    if (!exists(absolute)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
    sftp.name(id, [{ filename: absolute, longname: '', attrs: attributes(absolute) }])
  })
  sftp.on('OPENDIR', (id, path) =>
    dirs.has(path) ? sftp.handle(id, Buffer.from(path)) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE),
  )
  sftp.on('READDIR', (id, handle) => {
    if (listed) return sftp.status(id, STATUS_CODE.EOF)
    listed = true
    const rows = [...dirs, ...files.keys()]
      .filter((p) => p !== '/' && posix.dirname(p) === handle.toString())
      .map((p) => ({ filename: posix.basename(p), longname: '', attrs: attributes(p) }))
    if (!rows.length) return sftp.status(id, STATUS_CODE.EOF)
    sftp.name(id, rows)
  })
  sftp.on('LSTAT', (id, path) =>
    exists(path) ? sftp.attrs(id, attributes(path)) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE),
  )
  sftp.on('MKDIR', (id, path) => {
    if (exists(path) || !dirs.has(posix.dirname(path))) return sftp.status(id, STATUS_CODE.FAILURE)
    dirs.add(path)
    sftp.status(id, STATUS_CODE.OK)
  })
  sftp.on('RENAME', (id, path, dest) => {
    if (!exists(path) || (exists(dest) && !path.includes('/.querypier-')))
      return sftp.status(id, STATUS_CODE.FAILURE)
    for (const dir of [...dirs])
      if (dir === path || dir.startsWith(path + '/')) {
        dirs.delete(dir)
        dirs.add(dest + dir.slice(path.length))
      }
    for (const [p, data] of [...files])
      if (p === path || p.startsWith(path + '/')) {
        files.delete(p)
        files.set(dest + p.slice(path.length), data)
      }
    sftp.status(id, STATUS_CODE.OK)
  })
  sftp.on('REMOVE', (id, path) =>
    sftp.status(id, files.delete(path) ? STATUS_CODE.OK : STATUS_CODE.NO_SUCH_FILE),
  )
  sftp.on('RMDIR', (id, path) => {
    if ([...files.keys(), ...dirs].some((p) => p.startsWith(path + '/')))
      return sftp.status(id, STATUS_CODE.FAILURE)
    sftp.status(id, dirs.delete(path) ? STATUS_CODE.OK : STATUS_CODE.NO_SUCH_FILE)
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
    const path = handle.toString()
    const file = files.get(path)!
    const end = offset + data.length
    const next = end > file.length ? Buffer.concat([file, Buffer.alloc(end - file.length)]) : Buffer.from(file)
    data.copy(next, offset)
    files.set(path, next)
    sftp.status(id, STATUS_CODE.OK)
  })
  sftp.on('READ', (id, handle, offset, length) => {
    const path = handle.toString()
    reads.push(path)
    const data = files.get(path)!.subarray(offset, offset + length)
    if (path === '/proc/stat') {
      const fields = data.toString().trim().split(/\s+/)
      fields[1] = String(Number(fields[1]) + 20)
      fields[4] = String(Number(fields[4]) + 80)
      files.set(path, Buffer.from(fields.join(' ') + '\n'))
    }
    if (path === '/proc/net/dev') {
      const fields = data.toString().trim().split(/\s+/)
      fields[1] = String(Number(fields[1]) + 24000)
      fields[9] = String(Number(fields[9]) + 3600)
      files.set(path, Buffer.from(fields.join(' ') + '\n'))
    }
    if (data.length) sftp.data(id, data)
    else sftp.status(id, STATUS_CODE.EOF)
  })
  sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK))
}

export async function fixture(t: TestContext, publicKey?: string) {
  const dataDir = await mkdtemp(join(tmpdir(), 'querypier-ssh-'))
  const files = new Map<string, Buffer>()
  const reads: string[] = []
  const dirs = new Set(['/', '/demo', '/proc', '/proc/net'])
  const commands: string[] = []
  const display = { welcome: '', reply: (_text: string) => '' }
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
        if (display.welcome) channel.write(display.welcome)
        channel.on('data', (data: Buffer) => {
          commands.push(data.toString())
          channel.write(data.subarray(0, 1))
          channel.write(data.subarray(1))
          const reply = display.reply(data.toString())
          if (reply) channel.write(reply)
        })
      })
      session.on('sftp', (start) => serveFile(start(), files, reads, dirs))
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
  return {
    profile,
    options,
    dimensions,
    files,
    dirs,
    display,
    commands,
    reads,
    fingerprint,
    databases,
    forwards,
    dropConnections,
  }
}
