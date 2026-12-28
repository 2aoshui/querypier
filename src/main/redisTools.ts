import type { RedisEntry, RedisChange } from '../shared/types'

type Send = (args: string[]) => Promise<unknown>
const maxBytes = 1024 * 1024
const sizes = new Map([
  ['string', 'STRLEN'],
  ['hash', 'HLEN'],
  ['list', 'LLEN'],
  ['set', 'SCARD'],
  ['zset', 'ZCARD'],
  ['stream', 'XLEN'],
])

export function redisTools(send: Send) {
  async function read(name: string): Promise<RedisEntry> {
    if (typeof name !== 'string' || name.includes('\uFFFD')) throw Error('仅支持 UTF-8 文本键')
    const type = String(await send(['TYPE', name]))
    const ms = Number(await send(['PTTL', name]))
    if (type === 'none' || ms === -2) throw Error('键不存在或已过期，请刷新')
    const entry: RedisEntry = {
      name,
      type,
      ttl: ms < 0 ? -1 : Math.ceil(ms / 1000),
      expiresAt: ms < 0 ? undefined : Date.now() + ms,
    }
    const lengthCommand = sizes.get(type)
    if (lengthCommand) entry.length = Number(await send([lengthCommand, name]))
    if (type === 'string' && entry.length !== undefined && entry.length <= maxBytes) {
      const value = await send(['GETRANGE', name, '0', String(maxBytes)])
      if (typeof value === 'string' && !value.includes('\uFFFD') && Buffer.byteLength(value) === entry.length)
        entry.value = value
    }
    return entry
  }
  async function apply({ name, expected, value, ttl, remove }: RedisChange) {
    if (typeof name !== 'string' || !name || name.includes('\uFFFD')) throw Error('请输入有效的键名')
    if (ttl !== undefined && ttl !== -1 && (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 2147483647))
      throw Error('过期时间须为正整数秒，永久使用 -1')
    if (
      value !== undefined &&
      (typeof value !== 'string' || Buffer.byteLength(value) > maxBytes || value.includes('\uFFFD'))
    )
      throw Error('仅支持 1 MiB 以内的 UTF-8 字符串')
    if (!expected) {
      if (remove || value === undefined) throw Error('请填写新键的值')
      const args = ['SET', name, value, 'NX']
      if (ttl !== undefined && ttl > 0) args.push('EX', String(ttl))
      if ((await send(args)) !== 'OK') throw Error('该键已存在，未覆盖原值')
      return
    }
    if (expected.name !== name) throw Error('键名已变更，请重新读取')
    // The worker serializes this session. Do not hold WATCH open while a person is editing.
    await send(['WATCH', name])
    let multi = false,
      finished = false
    try {
      const now = await read(name)
      if (
        now.type !== expected.type ||
        now.value !== expected.value ||
        now.length !== expected.length ||
        Math.abs((expected.expiresAt ?? 0) - (now.expiresAt ?? 0)) > 1000
      )
        throw Error('键或过期时间已变化，请刷新后重新编辑')
      let command: string[]
      if (remove || value !== undefined) {
        if (now.type !== 'string' || now.value === undefined) throw Error('此键仅支持调整过期时间')
        if (remove) command = ['DEL', name]
        else {
          command = ['SET', name, value!, 'XX']
          if (ttl === undefined) command.push('KEEPTTL')
          else if (ttl > 0) command.push('EX', String(ttl))
        }
      } else if (ttl !== undefined) {
        if (ttl === -1 && now.ttl === -1) return
        command = ttl === -1 ? ['PERSIST', name] : ['EXPIRE', name, String(ttl)]
      } else throw Error('没有待提交的变更')
      await send(['MULTI'])
      multi = true
      await send(command)
      const replies = await send(['EXEC'])
      finished = true
      if (
        !Array.isArray(replies) ||
        replies.length !== 1 ||
        replies[0] instanceof Error ||
        !['OK', '1'].includes(String(replies[0]))
      )
        throw Error('写入未成功，键可能已变化或过期，请刷新')
    } finally {
      if (!finished) await send([multi ? 'DISCARD' : 'UNWATCH']).catch(() => {})
    }
  }
  return { read, apply }
}
