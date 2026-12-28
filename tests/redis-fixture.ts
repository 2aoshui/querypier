import { createServer as tcp } from 'node:net'
// Parse the RESP2 commands sent by the real redis client, including partial TCP frames.
export function redisFixture(reply: (args: string[]) => string) {
  return tcp((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length) {
        const first = buffer.indexOf('\r\n')
        if (first === -1) return
        const count = Number(buffer.toString('ascii', 1, first))
        const args: string[] = []
        let offset = first + 2
        for (let i = 0; i < count; i++) {
          const end = buffer.indexOf('\r\n', offset)
          if (end === -1) return
          const size = Number(buffer.toString('ascii', offset + 1, end))
          offset = end + 2
          if (buffer.length < offset + size + 2) return
          args.push(buffer.toString('utf8', offset, offset + size))
          offset += size + 2
        }
        buffer = buffer.subarray(offset)
        socket.write(reply(args))
      }
    })
  })
}

// A single-client RESP fixture, shared by desktop and backend tests.
export function keyFixture() {
  const values = new Map([['cart:2048', '{"items": 2}']])
  const expires = new Map<string, number>()
  const calls: string[][] = []
  const conflicts = { next: false }
  let queue: string[][] | undefined
  const bulk = (s?: string) =>
    s === undefined ? '$-1\r\n' : '$' + Buffer.byteLength(s) + '\r\n' + s + '\r\n'
  const list = (entries: string[]) => '*' + entries.length + '\r\n' + entries.join('')
  function handle(args: string[]): string {
    const [cmd, k, v] = args
    const current = values.get(k)
    const ttl = expires.get(k)
    if (cmd === 'MULTI') {
      queue = []
      return '+OK\r\n'
    }
    if (cmd === 'DISCARD') {
      queue = undefined
      return '+OK\r\n'
    }
    if (cmd === 'EXEC') {
      const pending = queue!
      queue = undefined
      if (conflicts.next) {
        conflicts.next = false
        return '*-1\r\n'
      }
      return list(pending.map(handle))
    }
    if (queue) {
      queue.push(args)
      return '+QUEUED\r\n'
    }
    switch (cmd) {
      case 'PING':
        return '+PONG\r\n'
      case 'AUTH':
      case 'SELECT':
      case 'WATCH':
      case 'UNWATCH':
        return '+OK\r\n'
      case 'SCAN':
        return list([bulk('0'), list([...values.keys()].map(bulk))])
      case 'PTTL':
        return (
          ':' + (current === undefined ? -2 : ttl === undefined ? -1 : Math.max(0, ttl - Date.now())) + '\r\n'
        )
      case 'GET':
      case 'GETRANGE':
        return bulk(current)
      case 'TYPE':
        return values.has(k) ? '+string\r\n' : '+none\r\n'
      case 'STRLEN':
        return ':' + Buffer.byteLength(current ?? '') + '\r\n'
      case 'DEL':
        values.delete(k)
        expires.delete(k)
        return ':1\r\n'
      case 'PERSIST':
        expires.delete(k)
        return ':1\r\n'
      case 'EXPIRE':
        expires.set(k, Date.now() + Number(v) * 1000)
        return ':1\r\n'
      case 'SET': {
        if ((args[3] === 'NX' && values.has(k)) || (args[3] === 'XX' && !values.has(k))) return bulk()
        values.set(k, v)
        if (args[4] === 'EX') expires.set(k, Date.now() + Number(args[5]) * 1000)
        else if (args[4] !== 'KEEPTTL') expires.delete(k)
        return '+OK\r\n'
      }
      default:
        return '-ERR unsupported command\r\n'
    }
  }
  const server = redisFixture((args) => {
    calls.push(args)
    return handle(args)
  })
  return { server, values, expires, calls, conflicts }
}
