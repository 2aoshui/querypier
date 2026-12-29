import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { samples } from './demo'
import { sslModes } from './tls'
import type { Kind, Profile, SshTunnel, SslMode } from '../shared/types'

type Entry = { profile: Profile; secret?: string; sshSecret?: string }
export interface Cipher {
  encrypt(value: string): string
  decrypt(value: string): string
}
const sshIdentity = (t?: SshTunnel) => JSON.stringify(t ? [t.host, t.port, t.user, t.keyFile ?? null] : null)
const identity = (p: Profile) =>
  JSON.stringify([
    p.kind,
    p.host,
    p.port,
    p.user,
    p.keyFile,
    p.tls,
    p.sslMode ?? null,
    p.sslCa ?? null,
    p.sslCert ?? null,
    p.sslKey ?? null,
    p.allowPublicKeyRetrieval ?? null,
    p.sshId ?? null,
    sshIdentity(p.sshTunnel),
  ])

function cleanTunnel(kind: Kind, t?: SshTunnel): SshTunnel | undefined {
  if (!t) return undefined
  if (!['mysql', 'es', 'redis'].includes(kind)) throw Error('此连接不能使用 SSH 跳板')
  const host = typeof t.host === 'string' ? t.host.trim() : ''
  const user = typeof t.user === 'string' ? t.user.trim() : ''
  const port = Number(t.port)
  if (!host || /[\s\\/?#@]/.test(host)) throw Error('请填写 SSH 跳板主机名或 IP 地址')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('请输入 1 到 65535 之间的 SSH 端口')
  if (!user) throw Error('请填写 SSH 跳板用户名')
  return {
    host,
    port,
    user,
    keyFile: typeof t.keyFile === 'string' && t.keyFile.trim() ? t.keyFile.trim() : undefined,
  }
}

function cleanSslMode(kind: Kind, mode?: SslMode): SslMode | undefined {
  if (mode === undefined || !['mysql', 'redis', 'es'].includes(kind)) return undefined
  if (!sslModes.includes(mode)) throw Error('不支持此 SSL 模式')
  if (kind !== 'mysql' && mode === 'preferred') return 'required'
  return mode
}

function cleanPath(value?: string) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function clean(p: Profile): Profile {
  const { kind, host, user, database, port, tls, name, group } = p
  if (!['mysql', 'ssh', 'redis', 'sqlite', 'es'].includes(kind)) throw Error('不支持此连接类型')
  if (p.sshId && (!['mysql', 'es', 'redis'].includes(kind) || typeof p.sshId !== 'string'))
    throw Error('此连接不能使用 SSH 跳板')
  if (p.sshId && p.sshTunnel) throw Error('不能同时选择已有 SSH 和自定义 SSH 隧道')
  if (!name.trim()) throw Error('请填写连接名称')
  if (kind === 'sqlite') {
    if (!database.trim()) throw Error('请选择 SQLite 文件')
  } else {
    if (!host.trim() || /[\s\\/?#@]/.test(host.trim())) throw Error('请填写主机名或 IP 地址')
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('请输入 1 到 65535 之间的端口')
    if (['mysql', 'ssh'].includes(kind) && !user.trim()) throw Error('请填写用户名')
  }
  const sshTunnel = cleanTunnel(kind, p.sshTunnel)
  const sslMode = cleanSslMode(kind, p.sslMode)
  const supportsSsl = ['mysql', 'redis', 'es'].includes(kind)
  return {
    id: p.id || randomUUID(),
    kind,
    host: host.trim(),
    port,
    name: name.trim(),
    group: group?.trim() || '我的连接',
    database: database.trim(),
    user: user.trim(),
    tls: sslMode !== undefined ? sslMode !== 'disabled' : !!tls,
    ...(sslMode !== undefined ? { sslMode } : {}),
    ...(supportsSsl && cleanPath(p.sslCa) ? { sslCa: cleanPath(p.sslCa) } : {}),
    ...(supportsSsl && cleanPath(p.sslCert) ? { sslCert: cleanPath(p.sslCert) } : {}),
    ...(supportsSsl && cleanPath(p.sslKey) ? { sslKey: cleanPath(p.sslKey) } : {}),
    ...(kind === 'mysql' && typeof p.allowPublicKeyRetrieval === 'boolean'
      ? { allowPublicKeyRetrieval: p.allowPublicKeyRetrieval }
      : {}),
    sshId: p.sshId || undefined,
    ...(sshTunnel ? { sshTunnel } : {}),
    keyFile: kind === 'ssh' ? p.keyFile : undefined,
  }
}

export class ProfileStore {
  private entries: Entry[]
  private file: string
  private hiddenFile: string
  private hiddenSamples: Set<string>
  constructor(
    dir: string,
    private cipher: Cipher,
  ) {
    this.file = join(dir, 'profiles.json')
    this.entries = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : []
    if (!Array.isArray(this.entries)) throw Error('连接配置文件无效')
    this.hiddenFile = join(dir, 'hidden-samples.json')
    const hidden = existsSync(this.hiddenFile) ? JSON.parse(readFileSync(this.hiddenFile, 'utf8')) : []
    if (!Array.isArray(hidden)) throw Error('示例连接配置无效')
    this.hiddenSamples = new Set(hidden.filter((v): v is string => typeof v === 'string'))
  }
  list() {
    return [
      ...samples.filter((s) => !this.hiddenSamples.has(s.id)),
      ...this.entries.map(({ profile, secret, sshSecret }) => ({
        ...profile,
        saved: !!secret,
        ...(profile.sshTunnel ? { sshTunnel: { ...profile.sshTunnel, saved: !!sshSecret } } : {}),
      })),
    ]
  }
  get(id: string) {
    const profile = this.list().find((p) => p.id === id)
    if (!profile) throw Error('找不到该连接')
    return profile
  }
  private validateRoute(p: Profile) {
    if (p.sshId && this.get(p.sshId).kind !== 'ssh') throw Error('请选择有效的 SSH 跳板')
  }
  private protectRoute(id: string) {
    const dependent = this.entries.find((e) => e.profile.sshId === id)
    if (dependent) throw Error('「' + dependent.profile.name + '」仍使用此跳板。请先更换或移除其 SSH 隧道。')
  }
  private previous(p: Profile) {
    const old = this.entries.find((e) => e.profile.id === p.id)
    if (p.id && !old) throw Error('不能修改示例连接或未知连接')
    return old
  }
  private replace(next: Entry[]) {
    writeFileSync(this.file + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.entries = next
  }
  private saveHidden(next: Set<string>) {
    writeFileSync(this.hiddenFile + '.tmp', JSON.stringify([...next], null, 2), { mode: 0o600 })
    renameSync(this.hiddenFile + '.tmp', this.hiddenFile)
    this.hiddenSamples = next
  }
  resolve(p: Profile): Profile {
    if (samples.some((s) => s.id === p.id)) return this.get(p.id)
    const old = this.previous(p)
    const profile = clean(p)
    this.validateRoute(profile)
    let resolved: Profile = profile
    if (p.password !== undefined) {
      resolved = { ...resolved, password: p.password || undefined }
    } else if (old?.secret) {
      if (identity(old.profile) !== identity(profile)) throw Error('连接地址或身份已变更，请重新输入密码')
      resolved = { ...resolved, password: this.cipher.decrypt(old.secret) }
    }
    if (resolved.sshTunnel) {
      if (p.sshTunnel?.password !== undefined) {
        resolved = {
          ...resolved,
          sshTunnel: { ...resolved.sshTunnel, password: p.sshTunnel.password || undefined },
        }
      } else if (old?.sshSecret) {
        if (sshIdentity(old.profile.sshTunnel) !== sshIdentity(resolved.sshTunnel)) {
          throw Error('SSH 跳板地址或身份已变更，请重新输入跳板密码')
        }
        resolved = {
          ...resolved,
          sshTunnel: { ...resolved.sshTunnel, password: this.cipher.decrypt(old.sshSecret) },
        }
      }
    }
    return resolved
  }
  save(p: Profile, remember: boolean, rememberSsh = remember) {
    const old = this.previous(p)
    const profile = clean(p)
    this.validateRoute(profile)
    if (old && identity(old.profile) !== identity(profile)) this.protectRoute(p.id)
    const secret =
      remember && p.password
        ? this.cipher.encrypt(p.password)
        : remember && p.password === undefined && old && identity(old.profile) === identity(profile)
          ? old.secret
          : undefined
    const sshSecret = !profile.sshTunnel
      ? undefined
      : rememberSsh && p.sshTunnel?.password
        ? this.cipher.encrypt(p.sshTunnel.password)
        : rememberSsh &&
            p.sshTunnel?.password === undefined &&
            old?.sshSecret &&
            sshIdentity(old.profile.sshTunnel) === sshIdentity(profile.sshTunnel)
          ? old.sshSecret
          : undefined
    this.replace([
      ...this.entries.filter((e) => e.profile.id !== profile.id),
      { profile, secret, ...(sshSecret ? { sshSecret } : {}) },
    ])
    return this.get(profile.id)
  }
  remove(id: string) {
    if (samples.some((s) => s.id === id)) {
      this.get(id)
      const next = new Set(this.hiddenSamples)
      next.add(id)
      this.saveHidden(next)
      return
    }
    this.previous(this.get(id))
    this.protectRoute(id)
    this.replace(this.entries.filter((e) => e.profile.id !== id))
  }
}
