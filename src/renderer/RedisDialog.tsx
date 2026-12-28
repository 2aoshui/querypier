import { useState, useEffect, useRef } from 'react'
import { KeyRound, RefreshCw, Check, Trash2, Search, ArrowLeft, Timer, Plus } from 'lucide-react'
import type { Profile, RedisEntry, RedisChange } from '../shared/types'
import { Modal } from './Dialogs'
import { message, type Notify } from './model'

type Props = {
  profile: Profile
  initial?: string
  close: () => void
  done: (name: string) => void
  notify: Notify
}
export function RedisDialog({ profile, initial, close, done, notify }: Props) {
  const [name, key] = useState(initial ?? '')
  const [creating, create] = useState(initial === undefined)
  const [entry, set] = useState<RedisEntry>()
  const [value, write] = useState('')
  const [mode, ttlMode] = useState('forever')
  const [seconds, ttl] = useState('3600')
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [pending, preview] = useState<RedisChange>()
  const seq = useRef(0)
  const text = creating || entry?.value !== undefined
  const changed = creating || (entry?.value !== value && text)
  const remaining = entry?.ttl === -1 ? '永久' : (entry?.ttl ?? 0) + ' 秒'
  const expiry = mode === 'keep' ? '保留原过期时间' : mode === 'forever' ? '永久有效' : seconds + ' 秒后过期'
  function reset() {
    set(undefined)
    write('')
    ttlMode('forever')
    report('')
    preview(undefined)
  }
  async function fetchKey() {
    if (!name) return
    const request = ++seq.current
    wait(true)
    reset()
    try {
      const snapshot = await window.pier.redisEntry(profile.id, name)
      if (request !== seq.current) return
      set(snapshot)
      write(snapshot.value ?? '')
      ttlMode('keep')
      ttl(snapshot.ttl > 0 ? String(snapshot.ttl) : '3600')
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (initial !== undefined) void fetchKey()
  }, [])
  async function apply() {
    if (!pending) return
    wait(true)
    try {
      await window.pier.redisChange(profile.id, pending)
      notify(pending.remove ? '已删除 ' + name : '已保存 ' + name)
      done(name)
    } catch (e) {
      report(message(e))
      preview(undefined)
    } finally {
      wait(false)
    }
  }
  function stage(remove = false) {
    report('')
    if (!name) return report('请填写键名')
    const lifetime = mode === 'keep' ? undefined : mode === 'forever' ? -1 : Number(seconds)
    if (!remove && mode === 'seconds' && (!Number.isSafeInteger(lifetime) || Number(lifetime) <= 0))
      return report('请输入正整数秒')
    preview({
      name,
      expected: entry,
      remove,
      value: changed && !remove ? value : undefined,
      ttl: remove ? undefined : lifetime,
    })
  }
  return (
    <Modal title="Redis 键管理" close={close} busy={busy}>
      <fieldset disabled={busy}>
        <div className="row-target">
          <KeyRound />
          {profile.name}
          <span>/</span> DB {profile.database || 0}
        </div>
        {pending ? (
          <>
            <div className="record-diff">
              <div>
                <strong>操作</strong>
                <span>
                  {pending.remove
                    ? '删除键'
                    : creating
                      ? '创建字符串键'
                      : changed
                        ? '更新字符串值'
                        : '修改过期时间'}
                </span>
              </div>
              <div>
                <strong>键名</strong>
                <span>{name}</span>
              </div>
              {!pending.remove && (
                <div>
                  <strong>有效期</strong>
                  <span>{expiry}</span>
                </div>
              )}
              {entry?.value !== undefined && (
                <div>
                  <strong>原值</strong>
                  <span>{entry.value}</span>
                </div>
              )}
              {pending.value !== undefined && (
                <div>
                  <strong>新值</strong>
                  <span className="added">{pending.value}</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="segments">
              <button
                className={!creating ? 'chosen' : ''}
                onClick={() => {
                  if (creating) {
                    reset()
                    create(false)
                  }
                }}
              >
                <KeyRound />
                查找与编辑
              </button>
              <button
                className={creating ? 'chosen' : ''}
                onClick={() => {
                  if (!creating) {
                    reset()
                    key('')
                    create(true)
                  }
                }}
              >
                <Plus />
                新增字符串键
              </button>
            </div>
            <label>
              键名
              <div className="field">
                <input
                  aria-label="Redis 键名"
                  value={name}
                  placeholder="例如 customer:42"
                  onChange={(e) => {
                    reset()
                    key(e.target.value)
                  }}
                  onKeyDown={(e) => {
                    if (!creating && e.key === 'Enter') void fetchKey()
                  }}
                />
                {!creating && (
                  <button onClick={fetchKey} disabled={!name}>
                    {entry ? <RefreshCw /> : <Search />}
                    {entry ? '刷新' : '读取'}
                  </button>
                )}
              </div>
            </label>
            {entry && (
              <div className="kv-meta">
                <b>{entry.type}</b>
                {entry.length != null && (
                  <span>
                    {entry.length} {entry.type === 'string' ? '字节' : '个元素'}
                  </span>
                )}
                <span>
                  <Timer size={14} />
                  读取时 TTL · {remaining}
                </span>
              </div>
            )}
            {text ? (
              <label>
                字符串值
                <textarea
                  aria-label="字符串值"
                  spellCheck={false}
                  className="value-input"
                  rows={6}
                  value={value}
                  onChange={(e) => write(e.target.value)}
                />
              </label>
            ) : (
              entry && <p>集合或大型、非文本字符串可以在此调整过期时间。查看内容请使用查询编辑器。</p>
            )}
            {(entry || creating) && (
              <div className="two">
                <label>
                  有效期
                  <select value={mode} onChange={(e) => ttlMode(e.target.value)}>
                    {!creating && <option value="keep">保留原过期时间</option>}
                    <option value="forever">永久有效</option>
                    <option value="seconds">指定秒数</option>
                  </select>
                </label>
                {mode === 'seconds' && (
                  <label>
                    过期秒数
                    <input
                      type="number"
                      min="1"
                      max="2147483647"
                      value={seconds}
                      onChange={(e) => ttl(e.target.value)}
                    />
                  </label>
                )}
              </div>
            )}
          </>
        )}
        {error && <div className="error">{error}</div>}
        <footer>
          {pending ? (
            <button onClick={() => preview(undefined)}>
              <ArrowLeft />
              返回编辑
            </button>
          ) : (
            entry &&
            text && (
              <button className="remove-row" onClick={() => stage(true)}>
                <Trash2 />
                删除键
              </button>
            )
          )}
          <div className="grow" />
          <button onClick={close}>取消</button>
          {pending ? (
            <button className={pending.remove ? 'danger' : 'primary'} onClick={apply}>
              <Check />
              {pending.remove ? '确认删除' : '确认写入'}
            </button>
          ) : (
            <button
              className="primary"
              disabled={!name || (!creating && (!entry || (!changed && mode === 'keep')))}
              onClick={() => stage()}
            >
              预览更改
            </button>
          )}
        </footer>
      </fieldset>
    </Modal>
  )
}
