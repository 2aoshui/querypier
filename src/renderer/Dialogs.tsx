import { useState, useEffect, useRef, type ReactNode } from 'react'
import {
  X,
  Check,
  ArrowRight,
  ChevronRight,
  Database,
  Server,
  Layers,
  HardDrive,
  Search,
  FileKey,
  FolderOpen,
  Eye,
  EyeOff,
  Upload,
  RefreshCw,
  ArrowLeftRight,
  Route,
  ShieldCheck,
} from 'lucide-react'
import type { DbObject, Kind, Profile, SslMode, SyncPlan, SyncTables, TableComparison } from '../shared/types'
import type { ImportData, SyncMode } from '../shared/api'
import { dbTarget, effectiveSslMode, engines, message, type Notify, type Ensure, gatewayFor } from './model'

export function Engine({ kind, size = 16 }: { kind: Kind; size?: number }) {
  const Icon = { mysql: Database, ssh: Server, redis: Layers, es: Search, sqlite: Database }[kind]
  return <Icon size={size} color={engines[kind].color} />
}
export function Modal({
  title,
  close,
  children,
  small,
  wide,
  busy,
}: {
  title: string
  close: () => void
  children: ReactNode
  small?: boolean
  wide?: boolean
  busy?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className={small ? 'small' : wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button disabled={busy} aria-label="关闭" className="icon" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}

function Password({
  value,
  onChange,
  saved,
  phrase,
  gateway,
}: {
  value?: string
  onChange: (value: string) => void
  saved?: boolean
  phrase?: boolean
  gateway?: boolean
}) {
  const [visible, setVisible] = useState(false)
  return (
    <label>
      {gateway ? 'SSH 跳板' : ''}
      {phrase ? '私钥口令' : '密码'}
      <div className="field">
        <input
          autoComplete="off"
          type={visible ? 'text' : 'password'}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={saved ? '留空沿用已保存的凭据' : '无密码可留空'}
        />
        <button
          type="button"
          title={visible ? '隐藏' : '显示'}
          className="icon"
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </div>
    </label>
  )
}
export function blank(kind: Kind): Profile {
  return {
    id: '',
    name: '',
    kind,
    port: engines[kind].port,
    user: '',
    host: kind === 'sqlite' ? '' : '127.0.0.1',
    database: kind === 'redis' ? '0' : '',
    group: '我的连接',
    tls: kind === 'es' || kind === 'mysql',
    ...(kind === 'mysql' ? { sslMode: 'preferred' as SslMode, allowPublicKeyRetrieval: true } : {}),
    ...(kind === 'es' ? { sslMode: 'verify_identity' as SslMode } : {}),
    ...(kind === 'redis' ? { sslMode: 'disabled' as SslMode } : {}),
  }
}

const sslOptions: { mode: SslMode; label: string; short: string; desc: string; mysqlOnly?: boolean }[] = [
  {
    mode: 'preferred',
    label: '优先加密 · Preferred（推荐）',
    short: '优先',
    desc: '像 Navicat 一样优先使用 TLS 加密（允许本地/内网自签名证书），若服务端未启用 SSL 则自动回退明文。',
    mysqlOnly: true,
  },
  {
    mode: 'disabled',
    label: '禁用 · Disabled',
    short: '禁用',
    desc: '不使用 TLS 加密，直接明文通信（仅建议本机或经 SSH 隧道的内网连接使用）。',
  },
  {
    mode: 'required',
    label: '必须加密 · Required',
    short: '必须',
    desc: '强制建立 TLS 加密连接，允许自签名证书，不校验 CA 签发链与主机名。',
  },
  {
    mode: 'verify_ca',
    label: '验证 CA · Verify CA',
    short: '验证 CA',
    desc: '强制加密并校验服务器证书是否由系统或下方指定的 CA 证书签发。',
  },
  {
    mode: 'verify_identity',
    label: '验证身份 · Verify Identity',
    short: '严格',
    desc: '最严格模式：校验 CA 证书链，且证书域名/IP 必须与连接主机名完全匹配。',
  },
]

function CertField({
  label,
  value,
  placeholder,
  onPick,
  onClear,
}: {
  label: string
  value?: string
  placeholder: string
  onPick: () => void
  onClear: () => void
}) {
  return (
    <label>
      {label}
      <div className="field">
        <input value={value?.split(/[\\/]/).pop() || ''} title={value || ''} placeholder={placeholder} readOnly />
        {value && (
          <button type="button" title="清除" onClick={onClear}>
            <X />
          </button>
        )}
        <button type="button" title={'选择' + label} onClick={onPick}>
          <FolderOpen />
        </button>
      </div>
    </label>
  )
}

export function Connection({
  profiles,
  groupPaths,
  initial,
  login,
  close,
  finish,
}: {
  profiles: Profile[]
  groupPaths: string[]
  initial: Profile
  login?: boolean
  close: () => void
  finish: (p: Profile, connect: boolean, password?: string, sshPassword?: string) => Promise<void>
}) {
  const [p, set] = useState(initial)
  const [remember, rememberSet] = useState(!!initial.saved)
  const [rememberSsh, rememberSshSet] = useState(!!initial.sshTunnel?.saved)
  const [section, setSection] = useState<'general' | 'ssl' | 'ssh'>('general')
  const [busy, wait] = useState(false)
  const [status, report] = useState({ text: '', error: false })
  const [sshPassword, setSshPassword] = useState<string>()
  const gates = profiles.filter((o) => o.kind === 'ssh')
  const gateway = gatewayFor(p, profiles)
  const key = p.kind === 'ssh' && !!p.keyFile
  const local = p.kind === 'sqlite'
  const hasTabs = !login && !local && p.kind !== 'ssh'
  const sslMode = effectiveSslMode(p)
  const sslChoices = sslOptions.filter((o) => !o.mysqlOnly || p.kind === 'mysql')
  const activeSsl = sslChoices.find((o) => o.mode === sslMode) ?? sslChoices[0]
  const tunnelMode: 'none' | 'existing' | 'custom' = p.sshTunnel ? 'custom' : p.sshId ? 'existing' : 'none'
  const allowPubKey = p.allowPublicKeyRetrieval ?? (sslMode === 'preferred' || sslMode === 'disabled')

  function edit(fields: Partial<Profile>) {
    set((old) => ({ ...old, ...fields }))
    report({ text: '', error: false })
  }
  function editTunnel(fields: Partial<NonNullable<Profile['sshTunnel']>>) {
    set((old) => ({
      ...old,
      sshId: undefined,
      sshTunnel: {
        host: old.sshTunnel?.host ?? '',
        port: old.sshTunnel?.port ?? 22,
        user: old.sshTunnel?.user ?? '',
        ...old.sshTunnel,
        ...fields,
      },
    }))
    report({ text: '', error: false })
  }
  async function attempt(action: () => Promise<void>) {
    wait(true)
    report({ text: '', error: false })
    try {
      await action()
    } catch (e) {
      report({ text: message(e), error: true })
    } finally {
      wait(false)
    }
  }
  function submit(test: boolean, connect: boolean) {
    void attempt(async () => {
      if (login) return finish(initial, true, p.password, sshPassword)
      const value: Profile = {
        ...p,
        name:
          p.name.trim() || engines[p.kind].label + ' · ' + (local ? p.database.split(/[\\/]/).pop() : p.host),
      }
      const tunnelSecret = value.sshTunnel ? value.sshTunnel.password : sshPassword
      if (test) {
        await window.pier.test(value, tunnelSecret)
        report({ text: '测试成功，可以连接', error: false })
      } else {
        const profile = await window.pier.save(value, remember, rememberSsh)
        set(profile)
        await finish(profile, connect, value.password, tunnelSecret)
      }
    })
  }
  const chooseDb = (create: boolean) =>
    attempt(async () => {
      const path = await window.pier.chooseDb(create)
      if (path) edit({ database: path })
    })
  const chooseCert = (field: 'sslCa' | 'sslCert' | 'sslKey', label: string) =>
    attempt(async () => {
      const path = await window.pier.chooseCert('选择' + label)
      if (path) edit({ [field]: path })
    })
  return (
    <Modal
      title={login ? '连接到 ' + p.name : p.id ? '编辑连接' : '新建连接'}
      close={close}
      busy={busy}
      small={login}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit(false, true)
        }}
      >
        <fieldset disabled={busy}>
          {!login && !p.id && (
            <div className="kinds">
              {(Object.keys(engines) as Kind[]).map((kind) => (
                <button
                  type="button"
                  className={kind === p.kind ? 'chosen' : ''}
                  key={kind}
                  onClick={() => {
                    setSshPassword(undefined)
                    rememberSshSet(false)
                    setSection('general')
                    set({ ...blank(kind), group: p.group })
                    report({ text: '', error: false })
                  }}
                >
                  <Engine kind={kind} size={19} />
                  {engines[kind].label}
                </button>
              ))}
            </div>
          )}
          {hasTabs && (
            <div className="conn-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={section === 'general'}
                className={section === 'general' ? 'chosen' : ''}
                onClick={() => setSection('general')}
              >
                常规
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={section === 'ssl'}
                className={section === 'ssl' ? 'chosen' : ''}
                onClick={() => setSection('ssl')}
              >
                <ShieldCheck size={14} />
                SSL / TLS
                <span className="conn-tab-badge">{activeSsl.short}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={section === 'ssh'}
                className={section === 'ssh' ? 'chosen' : ''}
                onClick={() => setSection('ssh')}
              >
                <Route size={14} />
                SSH 隧道
                {tunnelMode !== 'none' && (
                  <span className="conn-tab-badge">{tunnelMode === 'custom' ? '自定义' : '已有'}</span>
                )}
              </button>
            </div>
          )}
          {login ? (
            <p className="sync-endpoint">
              <Engine kind={p.kind} />
              {p.user && p.user + '@'}
              {p.host}:{p.port}
            </p>
          ) : (
            (!hasTabs || section === 'general') && (
              <>
                <div className="two">
                  <label>
                    连接名称
                    <input
                      value={p.name}
                      placeholder="自动命名"
                      onChange={(e) => edit({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    分组
                    <datalist id="profile-groups">
                      {groupPaths.map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                    <input
                      list="profile-groups"
                      value={p.group || ''}
                      placeholder="我的连接"
                      onChange={(e) => edit({ group: e.target.value })}
                    />
                  </label>
                </div>
                {local ? (
                  <label>
                    数据库文件
                    <div className="field">
                      <HardDrive />
                      <input readOnly placeholder="选择 .db 或 .sqlite 文件" value={p.database} />
                      <button type="button" onClick={() => chooseDb(false)}>
                        <FolderOpen />
                        打开
                      </button>
                      <button type="button" onClick={() => chooseDb(true)}>
                        新建
                      </button>
                    </div>
                  </label>
                ) : (
                  <>
                    <div className="two address">
                      <label>
                        主机
                        <input
                          value={p.host}
                          onChange={(e) => edit({ host: e.target.value })}
                          placeholder="IP 地址或域名"
                        />
                      </label>
                      <label>
                        端口
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={p.port || ''}
                          onChange={(e) => edit({ port: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                    <div className="two">
                      <label>
                        用户名
                        <input
                          autoComplete="off"
                          value={p.user}
                          onChange={(e) => edit({ user: e.target.value })}
                          placeholder={['ssh', 'mysql'].includes(p.kind) ? '必填' : '可留空'}
                        />
                      </label>
                      {p.kind === 'ssh' ? (
                        <label>
                          私钥文件（可选）
                          <div className="field">
                            <input
                              value={p.keyFile?.split(/[\\/]/).pop() || ''}
                              placeholder="默认密码登录"
                              readOnly
                            />
                            {p.keyFile && (
                              <button type="button" onClick={() => edit({ keyFile: undefined, password: '' })}>
                                <X />
                              </button>
                            )}
                            <button
                              type="button"
                              title="选择私钥"
                              onClick={() =>
                                attempt(async () => {
                                  const keyFile = await window.pier.chooseKey()
                                  if (keyFile) edit({ keyFile, password: '' })
                                })
                              }
                            >
                              <FileKey />
                            </button>
                          </div>
                        </label>
                      ) : (
                        <label>
                          {{ mysql: '默认数据库', redis: '逻辑库编号', es: '索引筛选', sqlite: '' }[p.kind]}
                          <input
                            value={p.database}
                            placeholder={p.kind === 'es' ? '如 logs-*，默认全部' : '可留空'}
                            onChange={(e) => edit({ database: e.target.value })}
                          />
                        </label>
                      )}
                    </div>
                  </>
                )}
              </>
            )
          )}
          {!local && (!hasTabs || section === 'general') && !(login && p.saved) && (
            <Password
              value={p.password}
              saved={p.saved && p.password === undefined}
              phrase={key}
              onChange={(password) => edit({ password })}
            />
          )}
          {!login && !local && (!hasTabs || section === 'general') && (
            <div className="options">
              <label>
                <input type="checkbox" checked={remember} onChange={(e) => rememberSet(e.target.checked)} />
                记住{key ? '口令' : '密码'}（系统加密）
              </label>
            </div>
          )}
          {hasTabs && section === 'ssl' && (
            <div className="conn-panel">
              <label>
                SSL / TLS 模式
                <select
                  value={sslMode}
                  onChange={(e) => {
                    const next = e.target.value as SslMode
                    edit({ sslMode: next, tls: next !== 'disabled' })
                  }}
                >
                  {sslChoices.map((o) => (
                    <option key={o.mode} value={o.mode}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="conn-hint">
                <ShieldCheck size={15} />
                <span>{activeSsl.desc}</span>
              </div>
              {sslMode !== 'disabled' && (
                <>
                  <CertField
                    label="CA 证书（可选）"
                    value={p.sslCa}
                    placeholder="留空使用系统默认受信任 CA"
                    onPick={() => chooseCert('sslCa', 'CA 证书')}
                    onClear={() => edit({ sslCa: undefined })}
                  />
                  <div className="two">
                    <CertField
                      label="客户端证书（可选）"
                      value={p.sslCert}
                      placeholder="双向认证 mTLS 用"
                      onPick={() => chooseCert('sslCert', '客户端证书')}
                      onClear={() => edit({ sslCert: undefined })}
                    />
                    <CertField
                      label="客户端私钥（可选）"
                      value={p.sslKey}
                      placeholder="配合客户端证书使用"
                      onPick={() => chooseCert('sslKey', '客户端私钥')}
                      onClear={() => edit({ sslKey: undefined })}
                    />
                  </div>
                </>
              )}
              {p.kind === 'mysql' && (sslMode === 'preferred' || sslMode === 'disabled') && (
                <div className="options">
                  <label>
                    <input
                      type="checkbox"
                      checked={allowPubKey}
                      onChange={(e) => edit({ allowPublicKeyRetrieval: e.target.checked })}
                    />
                    允许公钥检索（兼容未开 SSL 的 MySQL 8.0 caching_sha2_password 账号）
                  </label>
                </div>
              )}
            </div>
          )}
          {hasTabs && section === 'ssh' && (
            <div className="conn-panel">
              <div className="segments">
                {(
                  [
                    ['none', '直接连接'],
                    ['existing', '已有 SSH 连接'],
                    ['custom', '自定义 SSH 隧道'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={tunnelMode === mode ? 'chosen' : ''}
                    onClick={() => {
                      setSshPassword(undefined)
                      if (mode === 'none') {
                        edit({ sshId: undefined, sshTunnel: undefined })
                      } else if (mode === 'existing') {
                        edit({ sshTunnel: undefined, sshId: p.sshId || gates[0]?.id })
                      } else {
                        edit({
                          sshId: undefined,
                          sshTunnel: p.sshTunnel ?? { host: '', port: 22, user: 'root' },
                        })
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {tunnelMode === 'none' && (
                <div className="conn-hint">
                  <Route size={15} />
                  <span>直接连接到 {p.host || '目标主机'}:{p.port}，不经由 SSH 跳板转发。</span>
                </div>
              )}
              {tunnelMode === 'existing' && (
                <div className="tunnel-config">
                  <label>
                    <span>
                      <Route />
                      选择已有 SSH
                    </span>
                    <select
                      aria-label="SSH 跳板"
                      value={p.sshId || ''}
                      onChange={(e) => {
                        setSshPassword(undefined)
                        edit({ sshId: e.target.value || undefined, sshTunnel: undefined })
                      }}
                    >
                      <option value="">请选择 SSH 连接</option>
                      {gates.map((g) => (
                        <option value={g.id} key={g.id}>
                          {g.name} · {g.user}@{g.host}:{g.port}
                        </option>
                      ))}
                    </select>
                  </label>
                  {gateway ? (
                    <>
                      <p>
                        <ShieldCheck />经 {gateway.name} 访问 {p.host}:{p.port}，常规页请填写跳板机可达的内网地址。
                      </p>
                      {!gateway.saved && (
                        <Password
                          value={sshPassword}
                          onChange={setSshPassword}
                          phrase={!!gateway.keyFile}
                          gateway
                        />
                      )}
                    </>
                  ) : (
                    <p>
                      {gates.length
                        ? '请从下拉列表选择一个已保存的 SSH 连接。'
                        : '暂无已保存的 SSH 连接，可直接切换上方「自定义 SSH 隧道」。'}
                    </p>
                  )}
                </div>
              )}
              {tunnelMode === 'custom' && p.sshTunnel && (
                <>
                  <div className="two address">
                    <label>
                      SSH 跳板主机
                      <input
                        value={p.sshTunnel.host}
                        onChange={(e) => editTunnel({ host: e.target.value })}
                        placeholder="跳板机 IP 或域名"
                      />
                    </label>
                    <label>
                      SSH 端口
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={p.sshTunnel.port || ''}
                        onChange={(e) => editTunnel({ port: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div className="two">
                    <label>
                      SSH 用户名
                      <input
                        autoComplete="off"
                        value={p.sshTunnel.user}
                        onChange={(e) => editTunnel({ user: e.target.value })}
                        placeholder="必填"
                      />
                    </label>
                    <label>
                      SSH 私钥文件（可选）
                      <div className="field">
                        <input
                          value={p.sshTunnel.keyFile?.split(/[\\/]/).pop() || ''}
                          title={p.sshTunnel.keyFile || ''}
                          placeholder="默认密码登录"
                          readOnly
                        />
                        {p.sshTunnel.keyFile && (
                          <button
                            type="button"
                            onClick={() => editTunnel({ keyFile: undefined, password: '' })}
                          >
                            <X />
                          </button>
                        )}
                        <button
                          type="button"
                          title="选择 SSH 私钥"
                          onClick={() =>
                            attempt(async () => {
                              const keyFile = await window.pier.chooseKey()
                              if (keyFile) editTunnel({ keyFile, password: '' })
                            })
                          }
                        >
                          <FileKey />
                        </button>
                      </div>
                    </label>
                  </div>
                  <Password
                    value={p.sshTunnel.password}
                    saved={!!p.sshTunnel.saved && p.sshTunnel.password === undefined}
                    phrase={!!p.sshTunnel.keyFile}
                    gateway
                    onChange={(password) => editTunnel({ password })}
                  />
                  <div className="options">
                    <label>
                      <input
                        type="checkbox"
                        checked={rememberSsh}
                        onChange={(e) => rememberSshSet(e.target.checked)}
                      />
                      记住跳板{p.sshTunnel.keyFile ? '口令' : '密码'}（系统加密）
                    </label>
                  </div>
                  <div className="conn-hint">
                    <ShieldCheck size={15} />
                    <span>独立保存在当前连接内，不会在左侧 SSH 列表中新增项；常规页请填写跳板可达的数据库地址。</span>
                  </div>
                </>
              )}
            </div>
          )}
          {login && !local && p.kind !== 'ssh' && (gateway || p.sshTunnel) && (
            <div className="tunnel-config">
              <p>
                <ShieldCheck />经 {gateway ? gateway.name : `${p.sshTunnel!.host}:${p.sshTunnel!.port}`} 访问{' '}
                {p.host}:{p.port}
              </p>
              {((gateway && !gateway.saved) || (p.sshTunnel && !p.sshTunnel.saved)) && (
                <Password
                  value={sshPassword}
                  onChange={setSshPassword}
                  phrase={!!(gateway?.keyFile || p.sshTunnel?.keyFile)}
                  gateway
                />
              )}
            </div>
          )}
          {status.text && <div className={status.error ? 'error' : 'success'}>{status.text}</div>}
          <footer>
            {!login && (
              <button type="button" className="outline" onClick={() => submit(true, false)}>
                测试连接
              </button>
            )}
            <div className="grow" />
            {login ? (
              <button type="button" onClick={close}>
                取消
              </button>
            ) : (
              <button type="button" onClick={() => submit(false, false)}>
                仅保存
              </button>
            )}
            <button type="submit" className="primary">
              {busy ? '处理中…' : login ? '连接' : '保存并连接'}
              <ArrowRight />
            </button>
          </footer>
        </fieldset>
      </form>
    </Modal>
  )
}

type ToolProps = {
  source: Profile
  profiles: Profile[]
  tables: DbObject[]
  table?: string
  close: () => void
  notify: Notify
  refresh: (id: string, database?: string) => Promise<void>
  ensure: Ensure
  online: string[]
}
type EndpointProps = {
  side: '源' | '目标'
  value?: Profile
  options: Profile[]
  profiles: Profile[]
  online: string[]
  ensure: Ensure
  onChange: (p: Profile) => void
}
function Endpoint({ side, value: p, options, profiles, online, ensure, onChange }: EndpointProps) {
  const [schemas, set] = useState<DbObject[]>([])
  const [version, show] = useState('')
  const [err, report] = useState('')
  const [busy, wait] = useState(false)
  const [cycle, bump] = useState(0)
  const connected = !!p && online.includes(p.id)
  const mysql = p?.kind === 'mysql'
  const [pw, password] = useState('')
  const [jump, change] = useState<string>()
  const gateway = p && gatewayFor(p, profiles)
  useEffect(() => {
    let live = true
    if (!p || !connected) return
    const request = mysql ? window.pier.objects(p.id) : Promise.resolve([])
    void request
      .then((list) => {
        if (live) set(list)
      })
      .catch((e) => {
        if (live) report(message(e))
      })
    void window.pier
      .query(p.id, mysql ? 'SELECT VERSION()' : 'SELECT sqlite_version()')
      .then((grid) => {
        if (live) show(String(grid.rows[0]?.[0] ?? ''))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [p?.id, connected, cycle])
  async function connect() {
    if (!p) return
    wait(true)
    report('')
    try {
      await ensure(p, pw || undefined, jump)
      password('')
      change(undefined)
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="sync-endpoint">
      <b>
        <Database size={16} />
        {side}数据库<small>{connected ? '已连接' : '未连接'}</small>
      </b>
      <label>
        连接
        <select
          aria-label={side + '连接'}
          value={p?.id || ''}
          disabled={busy}
          onChange={(e) => onChange(options.find((x) => x.id === e.target.value)!)}
        >
          {!p && (
            <option disabled value="">
              请选择连接
            </option>
          )}
          {options.map((q) => (
            <option key={q.id} value={q.id}>
              {q.name}
            </option>
          ))}
        </select>
      </label>
      {p && (
        <>
          <label>
            数据库
            <div className="sync-db">
              <select
                aria-label={side + '数据库'}
                value={mysql ? p.database : 'main'}
                disabled={!connected || !mysql}
                onChange={(e) => onChange({ ...p, database: e.target.value })}
              >
                {mysql ? (
                  <>
                    <option value="" disabled>
                      选择数据库
                    </option>
                    {p.database && !schemas.some((o) => o.name === p.database) && (
                      <option>{p.database}</option>
                    )}
                    {schemas.map((o) => (
                      <option key={o.name}>{o.name}</option>
                    ))}
                  </>
                ) : (
                  <option value="main">main</option>
                )}
              </select>
              {connected && mysql && (
                <button
                  title="刷新数据库列表"
                  onClick={() => {
                    report('')
                    bump((n) => n + 1)
                  }}
                >
                  <RefreshCw size={14} />
                </button>
              )}
            </div>
          </label>
          <div className="sync-info">
            <span>类型</span>
            <span>
              {engines[p.kind].label} {version}
            </span>
            <span>{mysql ? '主机' : '文件'}</span>
            <span title={mysql ? p.host : p.database}>{mysql ? p.host + ':' + p.port : p.database}</span>
            <span>分组</span>
            <span>{p.group || '未分组'}</span>
            {gateway && (
              <>
                <span>跳板</span>
                <span>{gateway.name}</span>
              </>
            )}
          </div>
          {!connected && mysql && !p.saved && <Password value={pw} onChange={password} />}
          {!connected && gateway && !gateway.saved && (
            <Password value={jump} onChange={change} phrase={!!gateway.keyFile} gateway />
          )}
          {!connected && mysql && (
            <button disabled={busy} className="outline" onClick={connect}>
              {busy ? '连接中…' : '连接并读取库列表'}
            </button>
          )}
        </>
      )}
      {err && <p className="error">{err}</p>}
    </section>
  )
}

type Comparison = { tables: Exclude<SyncTables, string>; summary: string; rows: TableComparison[] }
const comparisonLabels = {
  different: '有差异',
  sourceOnly: '仅源库',
  targetOnly: '仅目标库',
  same: '一致',
  error: '无法比对',
}
function ComparisonRows({
  report,
  hidden,
  preview,
}: {
  report: Comparison
  hidden: boolean
  preview: (name: string) => void
}) {
  const [query, search] = useState('')
  const [status, filter] = useState('all')
  const [expanded, expand] = useState<string>()
  const term = query.trim().toLowerCase()
  const rows = report.rows.filter((row) => {
    if (!row.name.toLowerCase().includes(term)) return false
    if (status === 'changes') return row.status !== 'same' && row.status !== 'error'
    return status === 'all' || row.status === status
  })
  return (
    <section className="compare-results" hidden={hidden}>
      <b>{report.summary}</b>
      <div className="compare-tools">
        <input
          type="search"
          aria-label="搜索比对表名"
          placeholder="搜索表名"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="比对状态" value={status} onChange={(e) => filter(e.target.value)}>
          <option value="all">全部状态</option>
          <option value="changes">仅看差异（含独有表）</option>
          {Object.entries(comparisonLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <span>{rows.length} 张表</span>
      </div>
      <div className="compare-list" key={status + '/' + term}>
        {rows.map((row) => (
          <div className="compare-row" key={row.name} data-status={row.status}>
            <button
              className="compare-toggle"
              aria-expanded={expanded === row.name}
              onClick={() => expand(expanded === row.name ? undefined : row.name)}
            >
              <ChevronRight size={14} />
              <code title={row.name}>{row.name}</code>
              <span>{comparisonLabels[row.status]}</span>
              <span title={row.summary}>{row.summary}</span>
            </button>
            {row.changes > 0 && (
              <button className="compare-preview" onClick={() => preview(row.name)}>
                预览单表同步
              </button>
            )}
            {expanded === row.name && (
              <div className="compare-detail">
                <b>{row.name}</b> · {row.summary}
                {row.details.length > 0 && <pre>{row.details.join('\n')}</pre>}
              </div>
            )}
          </div>
        ))}
        {!rows.length && <p>{report.rows.length ? '没有匹配的表' : '两个数据库都没有可比对的表'}</p>}
      </div>
    </section>
  )
}

export function Transfer({
  mode: requested,
  source: initialSource,
  profiles,
  tables: initialTables,
  table: initial,
  notify,
  refresh,
  ensure,
  online,
  close,
}: ToolProps & { mode: SyncMode | 'import' }) {
  const [source, setSource] = useState(initialSource)
  const [tables, setTables] = useState(initialTables)
  const options = profiles.filter((p) => p.kind === source.kind)
  const available = tables.filter((t) => t.type === 'table')
  const [table, select] = useState(
    available.find((t) => t.name === initial)?.name || available[0]?.name || '',
  )
  const [dest, setDest] = useState<Profile | undefined>(() =>
    source.kind === 'mysql' ? { ...source, database: '' } : options.find((p) => p.id !== source.id),
  )
  const [mode, setMode] = useState(requested)
  const [preview, plan] = useState<SyncPlan & { tables: string | string[] }>()
  const [comparison, setComparison] = useState<Comparison>()
  const [selection, setSelection] = useState<string[]>()
  const [filter, search] = useState('')
  const multi = selection !== undefined
  function chooseTables(next?: string[]) {
    clear()
    setSelection(next)
  }
  const filtered = available.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()))
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const [file, load] = useState<ImportData>()
  const snapshotRef = useRef<string | undefined>(undefined)
  snapshotRef.current = file?.snapshotId
  useEffect(() => {
    return () => {
      if (snapshotRef.current) void window.pier.discardImport(snapshotRef.current).catch(() => {})
    }
  }, [])
  const [confirmed, confirm] = useState(false)
  const importing = mode === 'import'
  const mysql = source.kind === 'mysql'
  const readOnlyBatch = mysql && mode === 'schema'
  const ready =
    dest &&
    (!mysql ||
      !!(source.database && dest.database && online.includes(source.id) && online.includes(dest.id))) &&
    (dest.id !== source.id || dest.database !== source.database)
  const sourceOnline = online.includes(source.id)
  const [reload, again] = useState(0)
  useEffect(() => {
    if (
      importing ||
      (!reload && source.id === initialSource.id && source.database === initialSource.database)
    )
      return
    if (mysql && (!source.database || !sourceOnline)) return
    let live = true
    void (async () => {
      try {
        if (!sourceOnline) await ensure(source)
        if (!live) return
        const list = await window.pier.objects(dbTarget(source))
        if (live) {
          setTables(list)
          const choices = list.filter((o) => o.type === 'table')
          select(choices.find((o) => o.name === initial)?.name ?? choices[0]?.name ?? '')
        }
      } catch (e) {
        if (live) report(message(e))
      }
    })()
    return () => {
      live = false
    }
  }, [source.id, source.database, sourceOnline, reload])
  function pick(next: Profile, target?: Profile) {
    chooseTables()
    search('')
    if (next.id !== source.id || next.database !== source.database) {
      setTables([])
      select('')
      setSource(next)
      again((n) => n + 1)
    }
    setDest(target)
  }
  function clearPreview() {
    plan(undefined)
    report('')
    confirm(false)
  }
  function clear() {
    clearPreview()
    setComparison(undefined)
  }
  async function perform(op: () => Promise<void>) {
    wait(true)
    report('')
    try {
      await op()
    } catch (e) {
      clearPreview()
      report(message(e))
    } finally {
      wait(false)
    }
  }
  function inspect(tables: SyncTables) {
    if (mode === 'import' || !dest || !ready) return
    clearPreview()
    void perform(async () => {
      await ensure(source)
      await ensure(dest)
      const result = await window.pier.sync(dbTarget(source), dbTarget(dest), tables, mode)
      const all = typeof tables !== 'string' && !Array.isArray(tables)
      if (all || (Array.isArray(tables) && readOnlyBatch)) {
        if (!result.comparison) throw Error('未收到比对报告，请重新比对')
        setComparison({ tables, summary: result.summary, rows: result.comparison })
      } else {
        plan({ ...result, tables })
      }
    })
  }
  function apply() {
    void perform(async () => {
      if (mode === 'import') {
        if (!file || !confirmed) return
        const payload = file.snapshotId ? { snapshotId: file.snapshotId } : file
        const count = await window.pier.importRows(dbTarget(source), table, payload)
        snapshotRef.current = undefined
        notify('已向 ' + table + ' 导入 ' + count + ' 行')
        return close()
      }
      if (!dest || !ready || !preview?.changes || !confirmed || !preview.fingerprint) return
      await ensure(source)
      await ensure(dest)
      const result = await window.pier.sync(
        dbTarget(source),
        dbTarget(dest),
        preview.tables,
        mode,
        preview.fingerprint,
      )
      notify('同步完成 · ' + result.summary)
      close()
      await refresh(dest.id, dest.database)
    })
  }
  const scope =
    mode === 'data'
      ? '按主键逐表比对，每表限 10,000 行、16 MiB。全库比对将无主键或超限的表标为「无法比对」。同步保留目标库独有记录。'
      : '仅比对基本字段和主键。同步时补建缺失的表或字段，保留已有定义。' +
        (mysql ? 'MySQL DDL 会隐式提交，须逐表确认。' : '')
  const review = (
    <>
      {preview && (
        <div className="plan">
          <b>{preview.summary}</b>
          <pre>{preview.details.join('\n')}</pre>
        </div>
      )}
      {(importing ? !!file : !!preview?.changes) && (
        <label className="agree">
          <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
          确认写入 {importing ? source.name : dest?.name}
          {mysql ? ' / ' + (importing ? source.database : dest?.database) : ''} /{' '}
          {Array.isArray(preview?.tables) ? preview.tables.length + ' 张表' : (preview?.tables ?? table)}
        </label>
      )}
      {err && <div className="error">{err}</div>}
    </>
  )
  const execute = (
    <button
      className="primary"
      onClick={apply}
      disabled={
        !confirmed || (importing ? !file || !table : !ready || !preview?.changes || !preview.fingerprint)
      }
    >
      {importing ? <Check /> : <ArrowLeftRight />}
      {busy ? '处理中…' : importing ? '导入数据' : '执行同步'}
    </button>
  )
  if (comparison && dest) {
    const label = mode === 'schema' ? '结构' : '数据'
    const caption = (p: Profile) => p.name + (mysql ? ' / ' + p.database : '')
    const title = preview
      ? '单表同步预览'
      : (Array.isArray(comparison.tables) ? '多表比对' : '全库比对') + ' · 只读'
    return (
      <Modal wide title={title + ' · ' + label} close={close} busy={busy}>
        <fieldset className="sync-report" disabled={busy}>
          <div className="compare-path">
            <b title={caption(source)}>{caption(source)}</b>
            <ArrowRight />
            <b title={caption(dest)}>{caption(dest)}</b>
          </div>
          <p>{scope}</p>
          <ComparisonRows report={comparison} hidden={!!preview} preview={inspect} />
          {preview && <b className="compare-table">{preview.tables}</b>}
          {review}
          <footer>
            <button onClick={preview ? clearPreview : clear}>{preview ? '返回比对报告' : '返回设置'}</button>
            <div className="grow" />
            <button onClick={close}>关闭</button>
            {preview ? (
              execute
            ) : (
              <button className="outline" onClick={() => inspect(comparison.tables)}>
                <RefreshCw />
                {busy ? '处理中…' : '重新比对'}
              </button>
            )}
          </footer>
        </fieldset>
      </Modal>
    )
  }
  return (
    <Modal wide={!importing} title={importing ? '导入数据' : '数据库同步'} close={close} busy={busy}>
      <fieldset disabled={busy}>
        {!importing && (
          <div className="segments">
            {(['schema', 'data'] as const).map((k) => (
              <button
                key={k}
                className={mode === k ? 'chosen' : ''}
                onClick={() => {
                  chooseTables()
                  search('')
                  setMode(k)
                }}
              >
                {k === 'schema' ? '结构同步' : '数据同步'}
              </button>
            ))}
          </div>
        )}
        {!importing && (
          <div className="sync-path">
            <Endpoint
              key={'from-' + source.id}
              side="源"
              value={source}
              options={options}
              profiles={profiles}
              online={online}
              ensure={ensure}
              onChange={(value) => pick(value, dest)}
            />
            <div>
              <ArrowRight />
              <button title="交换源和目标" disabled={!dest} onClick={() => dest && pick(dest, source)}>
                <ArrowLeftRight />
              </button>
            </div>
            <Endpoint
              key={'to-' + dest?.id}
              side="目标"
              value={dest}
              options={options}
              profiles={profiles}
              online={online}
              ensure={ensure}
              onChange={(value) => pick(source, value)}
            />
          </div>
        )}
        <div className={importing ? 'two' : ''}>
          {importing && (
            <label>
              目标连接
              <div className="field">
                <Engine kind={source.kind} />
                {source.name}
                {mysql ? ' / ' + source.database : ''}
              </div>
            </label>
          )}
          <label>
            {importing ? '目标表' : '源表与同名目标表'}
            <div className="table-pick">
              {multi ? (
                <span>
                  {selection.length} / {available.length} 张表
                </span>
              ) : (
                <select
                  aria-label={importing ? '目标表' : '源表与同名目标表'}
                  value={table}
                  onChange={(e) => {
                    clear()
                    select(e.target.value)
                  }}
                >
                  {!available.length && <option value="">没有可用表</option>}
                  {available.map((t) => (
                    <option key={t.name}>{t.name}</option>
                  ))}
                </select>
              )}
              {!importing && (
                <>
                  <button
                    type="button"
                    disabled={!available.length}
                    onClick={() => {
                      chooseTables(multi ? undefined : table ? [table] : [])
                      search('')
                    }}
                  >
                    {multi ? '切换单表' : '多选'}
                  </button>
                  <button
                    type="button"
                    title="只读比对两个数据库中的所有表"
                    disabled={!ready}
                    onClick={() => inspect({ all: true })}
                  >
                    <Database size={14} />
                    全库比对
                  </button>
                </>
              )}
            </div>
          </label>
        </div>
        {multi && !preview && (
          <div className="pick-list">
            <div className="pick-tools">
              <input placeholder="筛选表名" value={filter} onChange={(e) => search(e.target.value)} />
              <button
                onClick={() => chooseTables([...new Set([...selection, ...filtered.map((t) => t.name)])])}
              >
                全选匹配
              </button>
              <button onClick={() => chooseTables([])}>清空</button>
            </div>
            <div className="pick-options">
              {filtered.map((t) => (
                <label title={t.name} key={t.name}>
                  <input
                    type="checkbox"
                    checked={selection.includes(t.name)}
                    onChange={(e) =>
                      chooseTables(
                        e.target.checked ? [...selection, t.name] : selection.filter((n) => n !== t.name),
                      )
                    }
                  />
                  <span>{t.name}</span>
                </label>
              ))}
              {!filtered.length && <p>没有匹配的表</p>}
            </div>
          </div>
        )}
        {importing ? (
          <>
            <button
              className="outline"
              onClick={() =>
                perform(async () => {
                  const data = await window.pier.readImport()
                  if (data) {
                    if (snapshotRef.current && snapshotRef.current !== data.snapshotId) {
                      void window.pier.discardImport(snapshotRef.current).catch(() => {})
                    }
                    clear()
                    load(data)
                  }
                })
              }
            >
              <Upload />
              选择 CSV 或 JSON 文件
            </button>
            {file ? (
              <>
                <b>
                  {file.file} · {file.totalRows ?? file.rows.length} 行
                </b>
                <div className="import-preview">
                  <table>
                    <thead>
                      <tr>
                        {file.columns.map((name) => (
                          <th key={name}>{name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {file.rows.slice(0, 4).map((r, i) => (
                        <tr key={i}>
                          {r.map((v, j) => (
                            <td key={j}>{v ?? 'NULL'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p>按字段名追加至已有表。支持 UTF-8 CSV（含表头）或 JSON 对象数组，最多 10,000 行、16 MiB。</p>
            )}
          </>
        ) : (
          <>
            {!ready && (
              <p className="design-warn">
                {!dest
                  ? '请创建另一个同类连接。'
                  : dest?.id === source.id && dest?.database === source.database
                    ? '源和目标不能是同一个数据库。'
                    : '请连接并选择源数据库和目标数据库。'}
              </p>
            )}
            <p>{scope}</p>
            {multi && (
              <p className="batch-note">
                {readOnlyBatch
                  ? '多表结构比对只读。可在报告中选择一张表预览同步。'
                  : '按勾选顺序处理，在目标库中一次提交。任一表写入失败会整批回滚。'}
              </p>
            )}
          </>
        )}
        {review}
        <footer>
          <div className="grow" />
          <button onClick={close}>关闭</button>
          {preview && (
            <button onClick={clear}>
              <RefreshCw />
              重新比较
            </button>
          )}
          {importing || preview ? (
            execute
          ) : (
            <button
              className="primary"
              onClick={() => inspect(selection ?? table)}
              disabled={!ready || (multi ? !selection.length : !table)}
            >
              <ArrowLeftRight />
              {busy ? '处理中…' : '预览差异'}
            </button>
          )}
        </footer>
      </fieldset>
    </Modal>
  )
}
