import { useState, useEffect, useRef, useImperativeHandle, type Ref } from 'react'
import {
  Zap,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Folder,
  Search,
  Plus,
  Settings2,
  History,
  Send,
  Star,
  Pencil,
  Trash2,
  Check,
  ArrowUpRight,
  CornerDownLeft,
} from 'lucide-react'
import type { QuickCommand } from '../shared/types'
import {
  commandVarPresets,
  expandCommandVariables,
  hasCommandVariables,
  type CommandVarContext,
} from '../shared/command-vars'
import { message, type Notify } from './model'
import { Modal } from './Dialogs'

type Menu = 'commands' | 'history' | 'targets'
export type DraftHandle = { fill: (text: string) => void }
export interface SessionTarget {
  targetId: string
  name: string
  user: string
  host: string
  port: number
}
interface Props {
  targetId: string
  active: boolean
  ready: boolean
  cwd?: string
  session?: Omit<SessionTarget, 'targetId'>
  sessions: SessionTarget[]
  notify: Notify
  draft: Ref<DraftHandle>
}
export function QuickBar({ targetId, active, ready, cwd, session, sessions, notify, draft }: Props) {
  const [text, type] = useState('')
  const [items, list] = useState<QuickCommand[]>([])
  const [filter, search] = useState('')
  const [closed, fold] = useState<string[]>([])
  const [menu, open] = useState<Menu>()
  const [manager, manage] = useState<'list' | QuickCommand>()
  const [history, record] = useState<string[]>([])
  const cursor = useRef(-1),
    saved = useRef('')
  const [all, broadcast] = useState(false)
  const [pending, confirm] = useState<{ targets: SessionTarget[]; line: string }>()
  const [busy, wait] = useState(false)
  const [maxHeight, limit] = useState(340)
  const input = useRef<HTMLInputElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const groups = Map.groupBy(
    items.filter((c) => [c.name, c.text, c.group].join(' ').toLowerCase().includes(filter.toLowerCase())),
    (c) => c.group,
  )
  const multiple = all && sessions.length > 1
  function varContext(): CommandVarContext {
    const info = session ?? sessions.find((s) => s.targetId === targetId)
    return {
      now: new Date(),
      host: info?.host,
      user: info?.user,
      port: info?.port,
      session: info?.name,
      cwd,
    }
  }
  function fill(line: string) {
    open(undefined)
    type(line)
    cursor.current = -1
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(line.length, line.length)
    })
  }
  function pickCommand(template: string) {
    fill(expandCommandVariables(template, varContext()))
  }
  useImperativeHandle(draft, () => ({ fill }))
  useEffect(() => {
    if (!active) {
      open(undefined)
      return
    }
    let alive = true
    window.pier
      .quickCommands()
      .then((entries) => {
        if (alive) list(entries)
      })
      .catch((e) => notify(message(e), true))
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (e.key === 'Escape') open(undefined)
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        popup('commands')
      }
    }
    const other = (e: PointerEvent) => {
      if (!bar.current?.contains(e.target as Node)) open(undefined)
    }
    document.addEventListener('pointerdown', other)
    document.addEventListener('keydown', key, true)
    return () => {
      alive = false
      document.removeEventListener('pointerdown', other)
      document.removeEventListener('keydown', key, true)
    }
  }, [active])
  useEffect(() => {
    broadcast(false)
  }, [sessions.map((p) => p.targetId).join(',')])
  function popup(name: Menu) {
    limit(Math.min(370, Math.max(145, (bar.current?.getBoundingClientRect().top || 380) - 54)))
    search('')
    open((old) => (old === name ? undefined : name))
  }
  function add() {
    open(undefined)
    manage({ id: '', group: items[0]?.group || '常用', name: '', text })
  }
  async function send(ids: string[], line: string) {
    wait(true)
    try {
      await window.pier.sendLine(ids, line)
      record((a) => [line, ...a.filter((v) => v !== line)].slice(0, 50))
      broadcast(false)
      confirm(undefined)
      fill('')
      if (ids.length > 1) notify('已发送到 ' + ids.length + ' 个 SSH 会话')
    } catch (e) {
      confirm(undefined)
      notify(message(e), true)
    } finally {
      wait(false)
    }
  }
  function submit() {
    if (!ready || busy || !text.trim()) return
    open(undefined)
    const line = expandCommandVariables(text, varContext())
    if (multiple) confirm({ targets: sessions, line })
    else void send([targetId], line)
  }
  return (
    <>
      <div ref={bar} className="quick-bar">
        <button
          className={'quick-toggle ' + (menu === 'commands' ? 'chosen' : '')}
          aria-label="快捷指令"
          aria-expanded={menu === 'commands'}
          title="快捷指令 (Ctrl+Shift+K)"
          onClick={() => popup('commands')}
        >
          <Zap size={14} />
          快捷{menu === 'commands' ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
        </button>
        <div className="quick-input">
          <input
            ref={input}
            autoComplete="off"
            spellCheck={false}
            aria-label="输入指令"
            placeholder="输入命令，回车发送"
            disabled={busy}
            value={text}
            maxLength={8192}
            onPaste={(e) => {
              if (/[\r\n]/.test(e.clipboardData.getData('text'))) {
                e.preventDefault()
                notify('一次只可发送一行，请逐条粘贴', true)
              }
            }}
            onChange={(e) => {
              type(e.target.value)
              cursor.current = -1
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                if (cursor.current < 0) saved.current = text
                cursor.current = Math.min(
                  history.length - 1,
                  Math.max(-1, cursor.current + (e.key === 'ArrowUp' ? 1 : -1)),
                )
                type(history[cursor.current] ?? saved.current)
              }
            }}
          />
          <button title="存为快捷指令" aria-label="存为快捷指令" onClick={add}>
            <Star size={14} />
          </button>
          <button title="发送历史" aria-label="发送历史" onClick={() => popup('history')}>
            <History size={15} />
            <ChevronUp size={11} />
          </button>
        </div>
        <button
          className={'quick-target ' + (multiple ? 'broadcast' : '')}
          aria-label="发送范围"
          onClick={() => popup('targets')}
        >
          {multiple ? '所有会话 (' + sessions.length + ')' : '当前会话'}
          <ChevronDown size={13} />
        </button>
        <button className="ssh-send" disabled={!text.trim() || busy || !ready} onClick={submit}>
          <Send size={13} />
          发送
        </button>
        {menu === 'commands' && (
          <div className="quick-popup" style={{ maxHeight }}>
            <label className="quick-find">
              <Search size={15} />
              <input
                autoFocus
                placeholder="搜索快捷指令"
                value={filter}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && groups.size) pickCommand([...groups.values()][0][0].text)
                }}
              />
            </label>
            <div className="quick-scroll">
              {Array.from(groups).map(([group, entries]) => (
                <div key={group}>
                  <button
                    className="quick-folder"
                    onClick={() =>
                      fold((a) => (a.includes(group) ? a.filter((v) => v !== group) : [...a, group]))
                    }
                  >
                    {closed.includes(group) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <Folder size={13} />
                    {group}
                    <small>{entries.length}</small>
                  </button>
                  {(!closed.includes(group) || !!filter) &&
                    entries.map((cmd) => (
                      <button
                        key={cmd.id}
                        className="quick-item"
                        title={
                          hasCommandVariables(cmd.text)
                            ? cmd.text + '\n展开结果：' + expandCommandVariables(cmd.text, varContext())
                            : cmd.text
                        }
                        onClick={() => pickCommand(cmd.text)}
                      >
                        <span>{cmd.name}</span>
                        <code>{cmd.text}</code>
                        <ArrowUpRight size={13} />
                      </button>
                    ))}
                </div>
              ))}
              {!groups.size && <p>没有匹配的指令</p>}
            </div>
            <div className="quick-footer">
              <button onClick={add}>
                <Plus size={14} />
                新增指令
              </button>
              <button
                onClick={() => {
                  open(undefined)
                  manage('list')
                }}
              >
                <Settings2 size={14} />
                管理指令
              </button>
            </div>
          </div>
        )}
        {menu === 'history' && (
          <div className="quick-popup quick-history" style={{ maxHeight }}>
            <div className="quick-scroll">
              {history.length ? (
                history.map((cmd) => (
                  <button key={cmd} title={cmd} className="quick-item" onClick={() => fill(cmd)}>
                    <History size={14} />
                    <code>{cmd}</code>
                    <CornerDownLeft size={14} />
                  </button>
                ))
              ) : (
                <p>暂无发送记录</p>
              )}
            </div>
            <div className="quick-footer">
              <small>只保留当前标签最近 50 条指令</small>
              <button
                onClick={() => {
                  record([])
                  cursor.current = -1
                  open(undefined)
                }}
              >
                清空
              </button>
            </div>
          </div>
        )}
        {menu === 'targets' && (
          <div className="quick-popup quick-scope">
            <button
              onClick={() => {
                broadcast(false)
                open(undefined)
              }}
            >
              当前会话{!multiple && <Check size={14} />}
            </button>
            <button
              disabled={sessions.length < 2}
              onClick={() => {
                broadcast(true)
                open(undefined)
              }}
            >
              所有会话 ({sessions.length}){multiple && <Check size={14} />}
            </button>
          </div>
        )}
      </div>
      {manager && (
        <CommandManager
          initial={manager}
          items={items}
          context={varContext()}
          close={() => manage(undefined)}
          update={list}
        />
      )}
      {pending && (
        <Modal
          title={'向 ' + pending.targets.length + ' 个 SSH 会话发送指令？'}
          busy={busy}
          close={() => confirm(undefined)}
        >
          <pre className="plan">{pending.line}</pre>
          <div className="close-list">
            {pending.targets.map((p) => (
              <div key={p.targetId}>
                <span>{p.name}</span>
                <small>
                  {p.user}@{p.host}:{p.port}
                </small>
              </div>
            ))}
          </div>
          <footer>
            <div className="grow" />
            <button disabled={busy} onClick={() => confirm(undefined)}>
              取消
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                send(
                  pending.targets.map((p) => p.targetId),
                  pending.line,
                )
              }
            >
              确认发送
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

function CommandManager({
  initial,
  items,
  context,
  close,
  update,
}: {
  initial: 'list' | QuickCommand
  items: QuickCommand[]
  context: CommandVarContext
  close: () => void
  update: (a: QuickCommand[]) => void
}) {
  const [editing, edit] = useState<QuickCommand | undefined>(initial === 'list' ? undefined : initial)
  const [removing, remove] = useState<QuickCommand>()
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const [term, search] = useState('')
  const codeInput = useRef<HTMLInputElement>(null)
  const groups = [
    ...new Set([...items.map((i) => i.group), '常用', '系统状态', '开发', '部署', '日志', '运维']),
  ]
  function insertVariable(token: string) {
    if (!editing) return
    const el = codeInput.current
    const start = el?.selectionStart ?? editing.text.length
    const end = el?.selectionEnd ?? editing.text.length
    const next = editing.text.slice(0, start) + token + editing.text.slice(end)
    report('')
    edit({ ...editing, text: next })
    const pos = start + token.length
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(pos, pos)
    })
  }
  function back() {
    edit(undefined)
    remove(undefined)
    report('')
    if (initial !== 'list') close()
  }
  async function save() {
    wait(true)
    try {
      if (removing) update(await window.pier.removeCommand(removing.id))
      else if (editing) update(await window.pier.saveCommand(editing))
      back()
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={
        removing ? '删除快捷指令' : editing ? (editing.id ? '编辑快捷指令' : '新增快捷指令') : '管理快捷指令'
      }
      close={close}
      busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (editing || removing) void save()
        }}
      >
        <fieldset disabled={busy}>
          {removing ? (
            <>
              <p>确认删除「{removing.name}」？</p>
              <pre className="plan">{removing.text}</pre>
            </>
          ) : editing ? (
            <>
              <div className="two">
                <label>
                  指令名称
                  <input
                    autoFocus
                    required
                    maxLength={60}
                    value={editing.name}
                    onChange={(e) => edit({ ...editing, name: e.target.value })}
                    placeholder="例如 查看日志"
                  />
                </label>
                <label>
                  指令分组
                  <select
                    required
                    aria-label="指令分组"
                    value={editing.group}
                    onChange={(e) => edit({ ...editing, group: e.target.value })}
                  >
                    {groups.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                指令内容
                <input
                  ref={codeInput}
                  required
                  className="quick-code"
                  maxLength={8192}
                  spellCheck={false}
                  autoComplete="off"
                  value={editing.text}
                  onPaste={(e) => {
                    if (/[\r\n]/.test(e.clipboardData.getData('text'))) {
                      e.preventDefault()
                      report('请粘贴单行指令')
                    }
                  }}
                  onChange={(e) => {
                    report('')
                    edit({ ...editing, text: e.target.value })
                  }}
                  placeholder="例如 bash deploy.sh {{#YYYYMMDD#}}"
                />
              </label>
              <div className="quick-vars">
                <span className="quick-vars-label">点击插入动态变量（支持自定义日期格式与 ±Nd 偏移）：</span>
                <div className="quick-var-list">
                  {commandVarPresets.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      className="quick-var-chip"
                      title={v.token + ' · ' + v.description}
                      onClick={() => insertVariable(v.token)}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>
              {hasCommandVariables(editing.text) && (
                <div className="quick-preview">
                  <small>点击指令后的展开预览</small>
                  <code>{expandCommandVariables(editing.text, context)}</code>
                </div>
              )}
              <p>保存在本机，所有 SSH 标签均可使用。请勿在指令中保存密码或令牌。</p>
            </>
          ) : (
            <>
              <input
                placeholder="按名称、分组或命令搜索"
                value={term}
                onChange={(e) => search(e.target.value)}
              />
              <div className="command-list">
                {items
                  .filter((i) =>
                    [i.group, i.name, i.text].join(' ').toLowerCase().includes(term.toLowerCase()),
                  )
                  .map((i) => (
                    <div key={i.id}>
                      <div>
                        <b>{i.name}</b> <small>{i.group}</small>
                        <code title={i.text}>{i.text}</code>
                      </div>
                      <button
                        type="button"
                        title="编辑"
                        aria-label={'编辑 ' + i.name}
                        onClick={() => edit(i)}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        title="删除"
                        aria-label={'删除 ' + i.name}
                        onClick={() => remove(i)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                {!items.length && <p>还没有保存的指令</p>}
              </div>
            </>
          )}
          {err && <div className="error">{err}</div>}
          <footer>
            <div className="grow" />
            {editing || removing ? (
              <>
                <button type="button" onClick={back}>
                  取消
                </button>
                <button className={removing ? 'danger' : 'primary'} type="submit">
                  {removing ? '确认删除' : '保存指令'}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={close}>
                  完成
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => edit({ id: '', group: groups[0] || '常用', name: '', text: '' })}
                >
                  <Plus />
                  新增指令
                </button>
              </>
            )}
          </footer>
        </fieldset>
      </form>
    </Modal>
  )
}
