import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { QuickCommand } from '../shared/types'
import type { Cipher } from './store'
import type { SshSession } from './ssh'

const examples: QuickCommand[] = [
  { id: 'pwd', name: '当前目录', text: 'pwd', group: '常用' },
  { id: 'ls', name: '查看文件', text: 'ls -lah', group: '常用' },
  { id: 'df', name: '磁盘空间', text: 'df -h', group: '系统状态' },
  { id: 'free', name: '内存使用', text: 'free -h', group: '系统状态' },
  { id: 'uptime', name: '运行时间', text: 'uptime', group: '系统状态' },
]
function line(text: string) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text)
  )
    throw Error('请输入一条不含换行或控制字符的指令')
  if (text.length > 8192) throw Error('单条指令最长 8192 个字符')
  return text
}

// A saved command is shared by this user's SSH tabs. Keystrokes and history are never stored here.
export class CommandStore {
  private path: string
  constructor(
    dir: string,
    private cipher: Cipher,
  ) {
    this.path = join(dir, 'ssh-commands.json')
  }
  list(): QuickCommand[] {
    if (!existsSync(this.path)) return examples.map((item) => ({ ...item }))
    try {
      const { encrypted } = JSON.parse(readFileSync(this.path, 'utf8'))
      const commands = JSON.parse(this.cipher.decrypt(encrypted))
      if (!Array.isArray(commands)) throw Error()
      return commands
    } catch {
      throw Error('无法读取快捷指令，请检查系统凭据和本地配置。原文件已保留。')
    }
  }
  private replace(items: QuickCommand[]) {
    const encrypted = this.cipher.encrypt(JSON.stringify(items))
    writeFileSync(this.path + '.tmp', JSON.stringify({ encrypted }), { mode: 0o600 })
    renameSync(this.path + '.tmp', this.path)
    return items
  }
  save(item: QuickCommand) {
    const commands = this.list()
    const name = line(item.name).trim(),
      group = line(item.group).trim(),
      text = line(item.text)
    if (name.length > 60 || group.length > 40) throw Error('指令名称最多 60 个字符，分组最多 40 个字符')
    if (commands.some((c) => c.id !== item.id && c.name === name && c.group === group))
      throw Error('该分组下已有同名指令')
    const index = commands.findIndex((c) => c.id === item.id)
    if (item.id && index < 0) throw Error('该指令已被删除')
    const updated = { id: item.id || randomUUID(), name, group, text }
    if (index < 0) commands.push(updated)
    else commands[index] = updated
    return this.replace(commands)
  }
  remove(id: string) {
    const commands = this.list()
    if (!commands.some((c) => c.id === id)) throw Error('找不到该指令')
    return this.replace(commands.filter((c) => c.id !== id))
  }
}

export function sendLine(
  shells: ReadonlyMap<string, Pick<SshSession, 'writable' | 'write'>>,
  ids: string[],
  text: string,
) {
  const input = line(text) + '\r'
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
    throw Error('请选择有效的 SSH 会话')
  // Check every intended PTY before writing to the first one. Never start or reconnect sessions automatically.
  const targets = ids.map((raw) => {
    const sep = raw.indexOf('::')
    const id = sep >= 0 ? raw.slice(0, sep) : raw
    const termId = sep >= 0 ? raw.slice(sep + 2) : undefined
    const session = shells.get(id)
    if (!session?.writable(termId)) throw Error('有 SSH 终端未就绪或已断开，本次未发送')
    return { session, termId }
  })
  for (const target of targets) target.session.write(input, target.termId)
}
