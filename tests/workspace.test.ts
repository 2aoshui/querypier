import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Groups } from '../src/main/groups'
import { CommandStore, sendLine } from '../src/main/ssh-commands'
import { samples } from '../src/main/demo'

test('分组 · 保留空目录、嵌套路径与连接，跨重启后可继续移动', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const layout = new Groups(dir)
  layout.change(samples, { op: 'create', path: '开发/测试/订单' })
  layout.change(samples, { op: 'move', id: samples[0].id, to: '开发/测试/订单' })
  layout.change(samples, { op: 'rename', path: '开发/测试', to: '开发/集成' })
  const restored = new Groups(dir)
  assert.equal(restored.display(samples)[0].group, '开发/集成/订单')
  assert.throws(() => restored.change(samples, { op: 'rename', path: '开发', to: '开发/集成' }))
  restored.change(samples, { op: 'delete', path: '开发/集成' })
  assert.ok(restored.paths(samples).includes('开发'))
  assert.equal(restored.display(samples)[0].group, '未分组')
  assert.equal(restored.display(samples)[1].group, '本地示例')
  assert.equal(samples[0].group, '本地示例')
})
test('SSH 快捷指令 · 加密存储接口、同名冲突和多会话预检', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-commands-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cipher = {
    encrypt: (v: string) => Buffer.from(v).toString('base64'),
    decrypt: (v: string) => Buffer.from(v, 'base64').toString(),
  }
  const store = new CommandStore(dir, cipher)
  const input = { id: '', name: '检查', group: '测试', text: 'echo hello' }
  const saved = store.save(input).at(-1)!
  assert.ok(saved.id)
  assert.ok(!readFileSync(join(dir, 'ssh-commands.json'), 'utf8').includes(input.text))
  assert.throws(() => store.save(input), /同名/)
  const edit = new CommandStore(dir, cipher)
  assert.equal(edit.save({ ...saved, text: 'pwd' }).at(-1)?.text, 'pwd')
  assert.ok(!edit.remove(saved.id).some((i) => i.id === saved.id))
  const sent: string[] = []
  const make = (ready: boolean) => ({
    writable: () => ready,
    write: (s: string) => {
      sent.push(s)
    },
  })
  const targets = new Map([
    ['a', make(true)],
    ['b', make(false)],
  ])
  assert.throws(() => sendLine(targets, ['a', 'b'], 'pwd'), /未就绪/)
  assert.throws(() => sendLine(targets, ['a'], 'pwd\necho'), /控制字符/)
  assert.deepEqual(sent, [])
  targets.set('b', make(true))
  sendLine(targets, ['a', 'b'], 'pwd')
  assert.deepEqual(sent, ['pwd\r', 'pwd\r'])
})
