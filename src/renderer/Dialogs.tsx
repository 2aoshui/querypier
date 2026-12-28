import { useState, useEffect, useRef, type ReactNode } from 'react'
import {
  X,
  Check,
  ArrowRight,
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
import type { DbObject, Kind, Profile, SyncPlan } from '../shared/types'
import type { ImportData, SyncMode } from '../shared/api'
import { engines, message, type Notify, type Ensure, gatewayFor } from './model'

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
    tls: kind === 'es',
  }
}

export function Connection({
  profiles,
  initial,
  login,
  close,
  finish,
}: {
  profiles: Profile[]
  initial: Profile
  login?: boolean
  close: () => void
  finish: (p: Profile, connect: boolean, password?: string, sshPassword?: string) => Promise<void>
}) {
  const [p, set] = useState(initial)
  const [remember, rememberSet] = useState(!!initial.saved)
  const [busy, wait] = useState(false)
  const [status, report] = useState({ text: '', error: false })
  const [sshPassword, setSshPassword] = useState<string>()
  const gates = profiles.filter((o) => o.kind === 'ssh')
  const gateway = gatewayFor(p, profiles)
  const key = p.kind === 'ssh' && !!p.keyFile
  const local = p.kind === 'sqlite'
  function edit(fields: Partial<Profile>) {
    set({ ...p, ...fields })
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
      const value = {
        ...p,
        name:
          p.name.trim() || engines[p.kind].label + ' · ' + (local ? p.database.split(/[\\/]/).pop() : p.host),
      }
      if (test) {
        await window.pier.test(value, sshPassword)
        report({ text: '测试成功，可以连接', error: false })
      } else {
        const profile = await window.pier.save(value, remember)
        set(profile)
        await finish(profile, connect, value.password, sshPassword)
      }
    })
  }
  const chooseDb = (create: boolean) =>
    attempt(async () => {
      const path = await window.pier.chooseDb(create)
      if (path) edit({ database: path })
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
                    set(blank(kind))
                    report({ text: '', error: false })
                  }}
                >
                  <Engine kind={kind} size={19} />
                  {engines[kind].label}
                </button>
              ))}
            </div>
          )}
          {login ? (
            <p className="endpoint">
              <Engine kind={p.kind} />
              {p.user && p.user + '@'}
              {p.host}:{p.port}
            </p>
          ) : (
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
                  <input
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
          )}
          {!local && !(login && p.saved) && (
            <Password
              value={p.password}
              saved={p.saved && p.password === undefined}
              phrase={key}
              onChange={(password) => edit({ password })}
            />
          )}
          {!login && !local && (
            <div className="options">
              <label>
                <input type="checkbox" checked={remember} onChange={(e) => rememberSet(e.target.checked)} />
                记住{key ? '口令' : '密码'}（系统加密）
              </label>
              {p.kind !== 'ssh' && (
                <label>
                  <input type="checkbox" checked={p.tls} onChange={(e) => edit({ tls: e.target.checked })} />
                  启用 TLS
                </label>
              )}
            </div>
          )}
          {!local && p.kind !== 'ssh' && (!login || gateway) && (
            <div className="tunnel-config">
              {!login && (
                <label>
                  <span>
                    <Route />
                    SSH 隧道
                  </span>
                  <select
                    aria-label="SSH 跳板"
                    value={p.sshId || ''}
                    onChange={(e) => {
                      setSshPassword(undefined)
                      edit({ sshId: e.target.value || undefined })
                    }}
                  >
                    <option value="">直接连接</option>
                    {gates.map((g) => (
                      <option value={g.id} key={g.id}>
                        {g.name} · {g.user}@{g.host}:{g.port}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {gateway ? (
                <>
                  <p>
                    <ShieldCheck />经 {gateway.name} 访问 {p.host}:{p.port}，请填写从跳板可达的数据库地址。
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
                !gates.length && <p>如需访问内网数据库，请先保存一个 SSH 连接。</p>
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
  refresh: (id: string) => Promise<void>
  ensure: Ensure
  online: string[]
}
export function Transfer({
  mode: requested,
  source,
  profiles,
  tables,
  table: initial,
  notify,
  refresh,
  ensure,
  online,
  close,
}: ToolProps & { mode: SyncMode | 'import' }) {
  const options = profiles.filter((p) => p.kind === source.kind && p.id !== source.id)
  const available = tables.filter((t) => t.type === 'table')
  const [table, select] = useState(
    available.find((t) => t.name === initial)?.name || available[0]?.name || '',
  )
  const [target, setTarget] = useState(options[0]?.id || '')
  const [mode, setMode] = useState(requested)
  const [preview, plan] = useState<SyncPlan>()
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
  const [pw, password] = useState('')
  const [file, load] = useState<ImportData>()
  const [confirmed, confirm] = useState(false)
  const dest = options.find((o) => o.id === target)
  const [jumpPassword, jump] = useState<string>()
  const gateway = dest && gatewayFor(dest, profiles)
  const importing = mode === 'import'
  function clear() {
    plan(undefined)
    report('')
    confirm(false)
  }
  async function perform(op: () => Promise<void>) {
    wait(true)
    report('')
    try {
      await op()
    } catch (e) {
      clear()
      report(message(e))
    } finally {
      wait(false)
    }
  }
  function apply() {
    void perform(async () => {
      if (mode === 'import') {
        if (!file || !confirmed) return
        const count = await window.pier.importRows(source.id, table, file)
        notify('已向 ' + table + ' 导入 ' + count + ' 行')
        return close()
      }
      if (!dest || (preview && (!confirmed || !preview.changes))) return
      await ensure(dest, pw || undefined, jumpPassword)
      const result = await window.pier.sync(source.id, target, selection ?? table, mode, preview?.fingerprint)
      if (!preview) return plan(result)
      notify('同步完成 · ' + result.summary)
      close()
      await refresh(target)
    })
  }
  return (
    <Modal wide={multi} title={importing ? '导入数据' : '数据库同步'} close={close} busy={busy}>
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
        <div className="two">
          <label>
            {importing ? '目标连接' : '源连接'}
            <div className="field">
              <Engine kind={source.kind} />
              {source.name}
            </div>
          </label>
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
              {!importing && !(source.kind === 'mysql' && mode === 'schema') && (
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
                  {file.file} · {file.rows.length} 行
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
            <label>
              目标连接
              <select
                value={target}
                onChange={(e) => {
                  clear()
                  password('')
                  jump(undefined)
                  setTarget(e.target.value)
                }}
              >
                {!options.length && (
                  <option value="">请先创建另一个 {engines[source.kind].label} 连接</option>
                )}
                {options.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.host ? p.host + '/' : ''}
                    {p.database || '未指定数据库'}
                  </option>
                ))}
              </select>
            </label>
            {dest && dest.kind !== 'sqlite' && !online.includes(target) && !dest.saved && (
              <Password value={pw} onChange={password} />
            )}
            {gateway && <p>目标库通过 SSH 跳板「{gateway.name}」连接</p>}
            {gateway && !gateway.saved && !online.includes(target) && (
              <Password value={jumpPassword} onChange={jump} phrase={!!gateway.keyFile} gateway />
            )}
            <p>
              {mode === 'data'
                ? '按主键比对并写入新增和变更记录，保留目标库独有的记录。'
                : '补建缺失的表或字段，保留已有定义。MySQL 结构变更会隐式提交。'}
            </p>
            {multi && (
              <p className="batch-note">按勾选顺序处理，在目标库中一次提交。任一表写入失败会整批回滚。</p>
            )}
            {preview && (
              <div className="plan">
                <b>{preview.summary}</b>
                <pre>{preview.details.join('\n')}</pre>
              </div>
            )}
          </>
        )}
        {(importing ? !!file : !!preview?.changes) && (
          <label className="agree">
            <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
            确认写入 {importing ? source.name : dest?.name} / {multi ? selection.length + ' 张表' : table}
          </label>
        )}
        {err && <div className="error">{err}</div>}
        <footer>
          <div className="grow" />
          <button onClick={close}>关闭</button>
          {preview && (
            <button onClick={clear}>
              <RefreshCw />
              重新比较
            </button>
          )}
          <button
            className="primary"
            onClick={apply}
            disabled={
              (multi ? !selection.length : !table) ||
              (importing ? !file || !confirmed : !dest || (!!preview && (!preview.changes || !confirmed)))
            }
          >
            {importing ? <Check /> : <ArrowLeftRight />}
            {busy ? '处理中…' : importing ? '导入数据' : preview ? '执行同步' : '预览差异'}
          </button>
        </footer>
      </fieldset>
    </Modal>
  )
}
