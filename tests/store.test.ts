import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProfileStore } from '../src/main/store'
import type { Profile } from '../src/shared/types'

const draft: Profile = {
  id: '',
  kind: 'mysql',
  name: 'Fixture',
  host: 'localhost',
  port: 3306,
  user: 'tester',
  database: 'demo',
  password: 'temporary-test-secret',
  tls: true,
}
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pier-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // A stand-in for the OS credential API. Production uses Electron safeStorage.
  const cipher = {
    encrypt: (value: string) => {
      assert.equal(value, draft.password)
      return 'ciphertext'
    },
    decrypt: (value: string) => {
      assert.equal(value, 'ciphertext')
      return draft.password!
    },
  }
  const store = new ProfileStore(dir, cipher)
  return { store, dir, cipher }
}

test('password persistence requires opt-in, and public profiles never contain a password', (t) => {
  const { store, dir, cipher } = fixture(t)
  const profile = store.save(draft, false)
  assert.equal(profile.saved, false)
  assert.equal(store.resolve(profile).password, undefined)
  const remembered = store.save({ ...profile, password: draft.password }, true)
  const json = readFileSync(join(dir, 'profiles.json'), 'utf8')
  assert(!json.includes(draft.password!))
  assert(!JSON.stringify(store.list()).includes(draft.password!))
  assert.equal(remembered.password, undefined)
  assert.equal(remembered.saved, true)
  const second = new ProfileStore(dir, cipher)
  assert.equal(second.resolve(second.get(remembered.id)).password, draft.password)
  second.remove(remembered.id)
  assert.throws(() => second.get(remembered.id))
})

test('editing endpoints or downgrading TLS cannot redirect stored passwords', (t) => {
  const { store } = fixture(t)
  const p = store.save(draft, true)
  assert.throws(() => store.resolve({ ...p, host: 'another.invalid' }))
  assert.throws(() => store.resolve({ ...p, tls: false }))
  const renamed = store.save({ ...p, name: 'New name' }, true)
  assert.equal(store.resolve(renamed).password, draft.password)
  const other = store.save({ ...p, user: 'other' }, true)
  assert.equal(other.saved, false)
  assert.equal(store.resolve(other).password, undefined)
})

test('SSH 跳板与数据库凭据隔离，引用中的跳板不能被删除或改向', (t) => {
  const { store } = fixture(t)
  const jump = store.save({ ...draft, kind: 'ssh', port: 22 }, false)
  const dest = store.save({ ...draft, sshId: jump.id }, true)
  assert.equal(store.get(dest.id).sshId, jump.id)
  assert.throws(() => store.resolve({ ...dest, sshId: undefined }), /变更/)
  assert.throws(() => store.remove(jump.id), /跳板/)
  assert.throws(() => store.save({ ...jump, host: 'different.test' }, false), /跳板/)
  assert.throws(() => store.save({ ...draft, sshId: dest.id }, false), /跳板/)
  assert.throws(() => store.save({ ...jump, sshId: jump.id }, false), /跳板/)
  store.save({ ...dest, sshId: undefined }, true)
  assert(!store.get(dest.id).saved)
  store.remove(jump.id)
})

test('unknown IDs cannot be modified, and built-in sample connections can be removed persistently', (t) => {
  const { store, dir, cipher } = fixture(t)
  assert.throws(() => store.save({ ...draft, id: '../bad' }, false))
  assert.throws(() => store.save({ ...draft, id: 'pier-demo' }, false))
  assert.throws(() => store.save({ ...draft, port: 70000 }, false))
  assert.throws(() => store.save({ ...draft, host: 'https://invalid/' }, false))

  store.remove('pier-replica')
  assert.equal(
    store.list().some((p) => p.id === 'pier-replica'),
    false,
  )
  assert.throws(() => store.get('pier-replica'))
  assert.throws(() => store.remove('pier-replica'))

  const reopened = new ProfileStore(dir, cipher)
  assert.equal(
    reopened.list().some((p) => p.id === 'pier-replica'),
    false,
  )
  assert.equal(
    reopened.list().some((p) => p.id === 'pier-demo'),
    true,
  )
})

test('SSL mode and custom inline SSH tunnel credentials are encrypted and isolated', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-store-tunnel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cipher = {
    encrypt: (value: string) => 'enc:' + Buffer.from(value, 'utf8').toString('base64'),
    decrypt: (value: string) => Buffer.from(value.replace(/^enc:/, ''), 'base64').toString('utf8'),
  }
  const store = new ProfileStore(dir, cipher)
  const saved = store.save(
    {
      ...draft,
      tls: false,
      sslMode: 'preferred',
      allowPublicKeyRetrieval: true,
      sshTunnel: {
        host: 'bastion.internal',
        port: 2222,
        user: 'jumpuser',
        password: 'jump-secret-password',
      },
    },
    true,
    true,
  )

  assert.equal(saved.sslMode, 'preferred')
  assert.equal(saved.allowPublicKeyRetrieval, true)
  assert.equal(saved.saved, true)
  assert.equal(saved.sshTunnel?.saved, true)
  assert.equal(saved.sshTunnel?.password, undefined)

  const disk = readFileSync(join(dir, 'profiles.json'), 'utf8')
  assert(!disk.includes('jump-secret-password'))
  assert(!disk.includes(draft.password!))
  assert(!JSON.stringify(store.list()).includes('jump-secret-password'))

  const reopened = new ProfileStore(dir, cipher)
  const resolved = reopened.resolve(reopened.get(saved.id))
  assert.equal(resolved.password, draft.password)
  assert.equal(resolved.sshTunnel?.password, 'jump-secret-password')

  // Changing SSH tunnel host clears saved tunnel credential so it cannot be redirected.
  const changed = reopened.save(
    {
      ...saved,
      sshTunnel: {
        host: 'other-bastion.internal',
        port: 2222,
        user: 'jumpuser',
      },
    },
    true,
    true,
  )
  assert.equal(changed.sshTunnel?.saved, false)
  assert.equal(reopened.resolve(reopened.get(changed.id)).sshTunnel?.password, undefined)
})

