import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Groups } from '../src/main/groups'
import { ProfileStore } from '../src/main/store'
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
test('分组 · 兼容旧配置，组内上下拖动不改变其他分组的连接位置', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacy = { paths: ['MySQL', 'SSH'], assignments: { X: 'SSH', Y: 'SSH' } }
  writeFileSync(join(dir, 'connection-groups.json'), JSON.stringify(legacy))
  const original = ['A', 'X', 'B', 'Y', 'C', 'Local']
  const profiles = original.map((id) => ({ ...samples[0], id, name: id, group: 'MySQL' }))
  const ids = (layout: Groups) => layout.display(profiles).map((p) => p.id)
  const layout = new Groups(dir)
  assert.deepEqual(ids(layout), original)
  layout.change(profiles, { op: 'reorder', id: 'Local', targetId: 'A', position: 'before' })
  const restored = new Groups(dir)
  assert.deepEqual(ids(restored), ['Local', 'X', 'A', 'Y', 'B', 'C'])
  restored.change(profiles, { op: 'reorder', id: 'Local', targetId: 'B', position: 'after' })
  for (const targetId of ['X', 'missing']) {
    assert.throws(() =>
      restored.change(profiles, { op: 'reorder', id: 'Local', targetId, position: 'before' }),
    )
  }
  assert.deepEqual(ids(new Groups(dir)), ['A', 'X', 'B', 'Y', 'Local', 'C'])
})
test('分组 · 手动排序后新增连接排在末尾，编辑和删除不打乱剩余顺序', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-groups-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ProfileStore(dir, { encrypt: (v) => v, decrypt: (v) => v })
  const add = (name: string) => store.save({ ...samples[0], id: '', group: '开发', name }, false)
  const a = add('A')
  const b = add('B')
  const layout = new Groups(dir)
  layout.change(store.list(), { op: 'reorder', id: b.id, targetId: a.id, position: 'before' })
  layout.change(store.list(), { op: 'create', path: '开发/子组' })
  const names = () =>
    new Groups(dir)
      .display(store.list())
      .filter((p) => p.group === '开发')
      .map((p) => p.name)
  add('C')
  store.save({ ...b, name: 'B2' }, false)
  layout.forget(b.id)
  assert.deepEqual(names(), ['B2', 'A', 'C'])
  store.remove(a.id)
  layout.forget(a.id, store.list())
  assert.deepEqual(names(), ['B2', 'C'])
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
