import { useState, useEffect, useRef } from 'react'
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  Play,
  History,
  FileUp,
  FolderOpen,
  ArrowLeftRight,
  Save,
  ChevronDown,
  Check,
  SquareTerminal,
  Braces,
  AlignLeft,
  KeyRound,
  TableProperties,
  ListTree,
  LoaderCircle,
} from 'lucide-react'
import { RedisDialog } from './RedisDialog'
import { IndexInfo } from './IndexInfo'
import { Result } from './Result'
import { Modal, Transfer, Engine } from './Dialogs'
import { Editor } from './Editor'
import { isSql, message, type Tab, type Notify, type Ensure } from './model'
import type { DbObject, Grid, Profile } from '../shared/types'

type Props = {
  tab: Tab
  closing: boolean
  finishClose: (confirmed: boolean) => void
  markDirty: (value: boolean) => void
  openScript: (code: string) => void
  active: boolean
  profiles: Profile[]
  objects: DbObject[]
  notify: Notify
  refresh: (id: string) => Promise<void>
  ensure: Ensure
  openTable: (o: DbObject) => void
  online: string[]
}
function requiresConfirmation(p: Profile, statement: string) {
  if (isSql(p)) return !/^(SELECT|SHOW|EXPLAIN|DESCRIBE|DESC|USE)\b/i.test(statement)
  if (p.kind === 'es')
    return !/^(GET|HEAD)\s|^POST\s+\/(?:[^?\s#]+\/)?(?:_search|_count)(?:\s|\?|$)/i.test(statement)
  return !/^(PING|INFO|SCAN|GET|MGET|TYPE|TTL|PTTL|EXISTS|HSCAN|HGET|HGETALL|STRLEN|DBSIZE|SCARD|LRANGE|LLEN|SSCAN|ZRANGE|XRANGE|SMEMBERS|ZCARD|HLEN|XINFO)\b/i.test(
    statement,
  )
}
export function Workbench({
  tab,
  closing,
  finishClose,
  markDirty,
  openScript,
  openTable,
  active,
  profiles,
  objects,
  notify,
  refresh,
  ensure,
  online,
}: Props) {
  const [busy, wait] = useState(false)
  const [result, show] = useState<Grid>()
  const [err, report] = useState('')
  const [ms, time] = useState(0)
  const [version, bump] = useState(0)
  const [height, setHeight] = useState(32)
  const [history, record] = useState<string[]>([])
  const [modal, open] = useState<'history' | 'schema' | 'import' | 'data' | 'confirm' | 'redis' | 'es'>()
  const [pending, stage] = useState('')
  const [sync, menu] = useState(false)
  const editor = useRef<EditorView | null>(null)
  const baseline = useRef<Text | null>(null)
  const modified = useRef(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const changed = (doc: Text, initial = false) => {
    if (initial) baseline.current = doc
    const dirty = !baseline.current?.eq(doc)
    if (modified.current !== dirty) {
      modified.current = dirty
      markDirty(dirty)
    }
  }
  const container = useRef<HTMLDivElement>(null)
  const p = tab.profile
  const relational = isSql(p)
  const source = objects.find((o) => o.name === tab.object)
  const write = (insert: string) => {
    const v = editor.current!
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert }, selection: { anchor: 0 } })
    v.focus()
  }
  const text = () => editor.current!.state.doc.toString()
  async function execute(q: string) {
    if (busy) return
    const start = performance.now()
    wait(true)
    report('')
    show(undefined)
    try {
      const grid = await window.pier.query(p.id, q)
      time(Math.round(performance.now() - start))
      show(grid)
      if (!relational && requiresConfirmation(p, q)) void refresh(p.id)
      if (relational && /^(CREATE|DROP|ALTER|USE|RENAME|ATTACH|DETACH)\b/i.test(q)) void refresh(p.id)
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
      bump((n) => n + 1)
      record((old) => [q, ...old.filter((t) => t !== q)].slice(0, 40))
    }
  }
  function run() {
    if (busy || tab.detached) return
    const { from, to } = editor.current!.state.selection.main
    const q = (to > from ? text().slice(from, to) : text()).trim()
    if (!q) return notify('请输入查询内容', true)
    if (requiresConfirmation(p, q)) {
      stage(q)
      open('confirm')
    } else void execute(q)
  }
  useEffect(() => {
    if (tab.auto) void execute(tab.code)
  }, [tab.id])
  async function format() {
    try {
      if (relational) {
        const { format } = await import('sql-formatter')
        write(
          format(text(), {
            language: p.kind === 'mysql' ? 'mysql' : 'sqlite',
            keywordCase: 'upper',
            tabWidth: 2,
          }),
        )
      } else {
        const [line, ...body] = text().trim().split('\n')
        if (!body.length) return
        write(line + '\n' + JSON.stringify(JSON.parse(body.join('\n')), null, 2))
      }
    } catch (e) {
      notify(message(e), true)
    }
  }
  async function save(close = false) {
    if (saving || !editor.current) return
    setSaving(true)
    setSaveError('')
    const doc = editor.current.state.doc
    try {
      if ((await window.pier.saveScript(doc.toString())) && editor.current) {
        baseline.current = doc
        changed(editor.current.state.doc)
        notify('查询已保存')
        if (close && !modified.current) finishClose(true)
      }
    } catch (e) {
      if (close) setSaveError(message(e))
      else notify(message(e), true)
    } finally {
      setSaving(false)
    }
  }
  async function load() {
    try {
      const value = await window.pier.readScript()
      if (value !== undefined) openScript(value)
    } catch (e) {
      notify(message(e), true)
    }
  }
  return (
    <>
      {tab.detached && (
        <div className="read-reason">
          连接已断开。草稿仍可编辑、复制或另存为文件。请重新连接后在新标签中执行。
        </div>
      )}
      <div className="toolbar">
        <button
          className="primary run"
          title="执行选中内容或全部文本 (Ctrl+Enter)"
          onClick={run}
          disabled={busy || tab.detached}
        >
          {busy ? <LoaderCircle className="spin" /> : <Play size={14} fill="currentColor" />}运行{' '}
          <kbd>Ctrl ↵</kbd>
        </button>
        {p.kind !== 'redis' && (
          <button title="格式化" onClick={format}>
            <AlignLeft />
            格式化
          </button>
        )}
        <i />
        <button className="icon" title="打开查询文件" onClick={load}>
          <FolderOpen />
        </button>
        <button className="icon" title="另存为 (Ctrl+S)" disabled={saving} onClick={() => save()}>
          <Save />
        </button>
        <button title="本标签的查询历史" onClick={() => open('history')}>
          <History />
          历史
        </button>
        <div className="grow" />
        {!tab.detached && p.kind === 'redis' && (
          <button className="accent-tool" disabled={busy} onClick={() => open('redis')}>
            <KeyRound />
            键管理
          </button>
        )}
        {!tab.detached && p.kind === 'es' && (
          <button className="accent-tool" onClick={() => open('es')}>
            <ListTree />
            索引详情
          </button>
        )}
        {!tab.detached && relational && (
          <>
            {source && (
              <button className="accent-tool" onClick={() => openTable(source)}>
                <TableProperties />
                浏览表
              </button>
            )}
            <button onClick={() => open('import')}>
              <FileUp />
              导入
            </button>
            <div
              className="relative"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) menu(false)
              }}
            >
              <button onClick={() => menu(!sync)}>
                <ArrowLeftRight />
                同步
                <ChevronDown size={12} />
              </button>
              {sync && (
                <div className="popup right">
                  <button
                    onClick={() => {
                      menu(false)
                      open('schema')
                    }}
                  >
                    结构同步
                  </button>
                  <button
                    onClick={() => {
                      menu(false)
                      open('data')
                    }}
                  >
                    数据同步
                  </button>
                </div>
              )}
            </div>
            <i />
          </>
        )}
        <span className="db-label" title={p.name}>
          <Engine kind={p.kind} size={14} />
          {p.kind === 'sqlite' && p.id.startsWith('pier-') ? p.database : p.name}
        </span>
      </div>
      <div className="split" ref={container}>
        <div className="editor-shell" style={{ height: height + '%' }}>
          <Editor
            tab={tab}
            active={active}
            objects={objects}
            editor={editor}
            run={run}
            save={save}
            changed={changed}
          />
          <span className="language">
            {relational ? (
              'SQL'
            ) : p.kind === 'redis' ? (
              <>
                <SquareTerminal /> Redis
              </>
            ) : (
              <>
                <Braces /> Query DSL
              </>
            )}
          </span>
        </div>
        <div
          className="splitter"
          onDoubleClick={() => setHeight(32)}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box = container.current!.getBoundingClientRect()
            setHeight(Math.min(78, Math.max(14, (100 * (e.clientY - box.top)) / box.height)))
          }}
        />
        <Result key={version} result={result} busy={busy} ms={ms} error={err} notify={notify} />
      </div>
      {closing && (
        <Modal
          title="保存查询更改？"
          small
          busy={saving}
          close={() => {
            setSaveError('')
            finishClose(false)
          }}
        >
          <p>「{tab.name}」有未保存的内容。关闭后将无法恢复。</p>
          {saveError && <div className="error">{saveError}</div>}
          <footer>
            <button disabled={saving} onClick={() => finishClose(true)}>
              放弃更改
            </button>
            <div className="grow" />
            <button
              disabled={saving}
              onClick={() => {
                setSaveError('')
                finishClose(false)
              }}
            >
              继续编辑
            </button>
            <button disabled={saving} className="primary" onClick={() => save(true)}>
              <Save />
              保存并关闭
            </button>
          </footer>
        </Modal>
      )}
      {modal === 'redis' ? (
        <RedisDialog
          profile={p}
          initial={tab.object}
          notify={notify}
          close={() => open(undefined)}
          done={(name) => {
            open(undefined)
            void refresh(p.id)
            if (tab.object === name && text() === tab.code) void execute(tab.code)
            else if (!tab.object && text() === tab.code && tab.code.startsWith('SCAN '))
              void execute(tab.code)
          }}
        />
      ) : modal === 'es' ? (
        <IndexInfo profile={p} objects={objects} initial={tab.object} close={() => open(undefined)} />
      ) : modal === 'history' ? (
        <Modal title="查询历史" close={() => open(undefined)}>
          <div className="history">
            {history.map((q, i) => (
              <button
                key={i}
                onClick={() => {
                  if (modified.current) openScript(q)
                  else write(q)
                  open(undefined)
                }}
              >
                <History />
                <code>{q}</code>
              </button>
            ))}
            {!history.length && <p>此标签还没有查询记录。</p>}
          </div>
          <footer>
            <span>仅保留本标签最近 40 条记录</span>
            <div className="grow" />
            <button onClick={() => record([])}>清空记录</button>
          </footer>
        </Modal>
      ) : modal === 'confirm' ? (
        <Modal title="确认执行" close={() => open(undefined)}>
          <p>
            以下操作可能修改 <b>{p.name}</b> 中的数据或会话状态。请核对语句和目标连接。
          </p>
          <pre className="plan">{pending}</pre>
          <footer>
            <div className="grow" />
            <button onClick={() => open(undefined)}>取消</button>
            <button
              className="primary"
              onClick={() => {
                open(undefined)
                void execute(pending)
              }}
            >
              <Check />
              确认执行
            </button>
          </footer>
        </Modal>
      ) : (
        modal && (
          <Transfer
            mode={modal}
            source={p}
            table={tab.object}
            profiles={profiles}
            tables={objects}
            notify={notify}
            refresh={refresh}
            ensure={ensure}
            online={online}
            close={() => open(undefined)}
          />
        )
      )}
    </>
  )
}
