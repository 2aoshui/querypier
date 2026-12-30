import { useState, useEffect, useRef } from 'react'
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  Play,
  Square,
  FilePlus2,
  CodeXml,
  Route,
  Database,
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
import { ScriptResults, type ScriptRun } from './ScriptResults'
import './query.css'
import { Modal, Transfer, Engine, Connection } from './Dialogs'
import { Editor } from './Editor'
import { dbTarget, gatewayFor, isSql, message, type Tab, type Notify, type Ensure } from './model'
import { formatJsonLossless } from '../shared/json-format'
import { splitSqlScript, type SqlStatement } from '../shared/sql-script'
import type { DbObject, Grid, Profile } from '../shared/types'

type Props = {
  tab: Tab
  switchProfile: (p: Profile) => void
  newQuery: () => void
  schemas: DbObject[]
  chooseDatabase: (value: string) => void
  savers: Map<string, () => Promise<boolean>>
  closing: boolean
  finishClose: (confirmed: boolean) => void
  markDirty: (value: boolean) => void
  markRunning?: (value: boolean) => void
  openScript: (code: string) => void
  active: boolean
  profiles: Profile[]
  objects: DbObject[]
  notify: Notify
  refresh: (id: string, database?: string) => Promise<void>
  ensure: Ensure
  openTable: (o: DbObject) => void
  online: string[]
  editorAppearance?: string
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
  savers,
  schemas,
  chooseDatabase,
  switchProfile,
  newQuery,
  closing,
  finishClose,
  markDirty,
  markRunning,
  openScript,
  openTable,
  active,
  profiles,
  objects,
  notify,
  refresh,
  ensure,
  online,
  editorAppearance,
}: Props) {
  const [busy, wait] = useState(false)
  const [stopping, setStopping] = useState(false)
  const activeTask = useRef('')
  const [result, show] = useState<Grid>()
  const [script, setScript] = useState<ScriptRun>()
  const [err, report] = useState('')
  const [ms, time] = useState(0)
  const [version, bump] = useState(0)
  const [height, setHeight] = useState(32)
  const [history, record] = useState<string[]>([])
  const [modal, open] = useState<'history' | 'schema' | 'import' | 'data' | 'confirm' | 'redis' | 'es'>()
  const [login, ask] = useState<Profile>()
  const [snippets, list] = useState(false)
  const [pending, stage] = useState<{ text: string; statements: SqlStatement[] }>({
    text: '',
    statements: [],
  })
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
  async function stopTask() {
    const taskId = activeTask.current
    if (!taskId || stopping) return
    setStopping(true)
    try {
      const res = await window.pier.cancelTask(taskId)
      if (res.note) notify(res.note, true)
    } catch (e) {
      notify(message(e), true)
    } finally {
      if (activeTask.current === taskId) setStopping(false)
    }
  }
  async function execute(q: string, statements: SqlStatement[] = [{ sql: q, line: 1 }]) {
    if (busy) return
    const taskId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${tab.id}-${Date.now()}`
    activeTask.current = taskId
    const start = performance.now()
    wait(true)
    setStopping(false)
    markRunning?.(true)
    report('')
    show(undefined)
    setScript(undefined)
    try {
      const batch = statements.length > 1
      const results = batch
        ? await window.pier.runScript(
            dbTarget(p),
            statements.map((s) => s.sql),
            taskId,
          )
        : [{ grid: await window.pier.query(dbTarget(p), statements[0].sql, taskId), ms: 0 }]
      time(Math.round(performance.now() - start))
      if (batch) setScript({ statements, results })
      else show(results[0].grid)
      const database = results.findLast((r) => r.grid?.database)?.grid?.database
      if (database) chooseDatabase(database)
      if (!relational && requiresConfirmation(p, q)) void refresh(p.id)
      if (relational) {
        const ddl = statements.filter(
          ({ sql }, i) =>
            results[i]?.grid && /^(CREATE|DROP|ALTER|RENAME|ATTACH|DETACH|TRUNCATE)\b/i.test(sql),
        )
        if (ddl.length) {
          const reloadAll =
            database || ddl.some(({ sql }) => /^(?:CREATE|DROP|ALTER)\s+(?:DATABASE|SCHEMA)\b/i.test(sql))
          void refresh(p.id, reloadAll ? undefined : p.database)
        }
      }
    } catch (e) {
      report(message(e))
    } finally {
      if (activeTask.current === taskId) {
        activeTask.current = ''
        setStopping(false)
      }
      wait(false)
      markRunning?.(false)
      bump((n) => n + 1)
      record((old) => [q, ...old.filter((t) => t !== q)].slice(0, 40))
    }
  }
  async function changeTarget(next: Profile, password?: string, sshPassword?: string) {
    wait(true)
    try {
      await ensure(next, password, sshPassword)
      switchProfile(next)
      ask(undefined)
      show(undefined)
      setScript(undefined)
      report('')
      bump((n) => n + 1)
    } finally {
      wait(false)
    }
  }
  function chooseConnection(id: string) {
    const next = profiles.find((x) => x.id === id)
    if (!next) return
    const jump = gatewayFor(next, profiles)
    if (
      !online.includes(id) &&
      next.kind !== 'sqlite' &&
      (!next.saved || (jump && !jump.saved) || (next.sshTunnel && !next.sshTunnel.saved))
    )
      ask(next)
    else void changeTarget(next).catch((e) => notify(message(e), true))
  }
  function snippet(sql: string) {
    const view = editor.current!
    view.dispatch(view.state.replaceSelection(sql))
    view.focus()
    list(false)
  }
  function run(explain = false) {
    if (busy || tab.detached) return
    const { selection, doc } = editor.current!.state
    const { from, to } = selection.main
    const input = to > from ? doc.sliceString(from, to) : doc.toString()
    const q = input.trim()
    if (!q) return notify('请输入查询内容', true)
    let statements: SqlStatement[] = [{ sql: q, line: 1 }]
    if (p.kind === 'mysql' || p.kind === 'sqlite') {
      const offset = to > from ? doc.lineAt(from).number - 1 : 0
      try {
        statements = splitSqlScript(input, p.kind).map(({ sql, line }) => ({ sql, line: line + offset }))
      } catch (e) {
        return notify((offset ? '选区内' : '') + message(e), true)
      }
      if (!statements.length) return notify('请输入可执行的 SQL', true)
    }
    if (explain) {
      if (statements.length !== 1 || !/^(SELECT|WITH)\b/i.test(statements[0].sql))
        return notify('请选择一条 SELECT 或 WITH 查询查看执行计划', true)
      return void execute((p.kind === 'mysql' ? 'EXPLAIN ' : 'EXPLAIN QUERY PLAN ') + statements[0].sql)
    }
    if (statements.some(({ sql }) => requiresConfirmation(p, sql))) {
      stage({ text: q, statements })
      open('confirm')
    } else void execute(q, statements)
  }
  function locate(line: number) {
    const view = editor.current
    if (!view || line > view.state.doc.lines) return
    view.dispatch({ selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true })
    view.focus()
  }
  useEffect(() => {
    if (!tab.auto || tab.detached) return
    if (p.kind === 'mysql' && !p.database && tab.code === 'SHOW DATABASES;' && schemas.length) {
      show({ columns: ['Database'], rows: schemas.map((o) => [o.name]) })
      return
    }
    void execute(tab.code)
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
        write(line + '\n' + formatJsonLossless(body.join('\n'), 2))
      }
    } catch (e) {
      notify(message(e), true)
    }
  }
  useEffect(() => {
    savers.set(tab.id, () => save())
    return () => {
      savers.delete(tab.id)
    }
  }, [savers, tab.id, saving])
  async function save(close = false) {
    if (saving || !editor.current) return false
    setSaving(true)
    setSaveError('')
    const doc = editor.current.state.doc
    try {
      if ((await window.pier.saveScript(doc.toString())) && editor.current) {
        baseline.current = doc
        changed(editor.current.state.doc)
        notify('查询已保存')
        if (close && !modified.current) finishClose(true)
        return !modified.current
      }
    } catch (e) {
      if (close) setSaveError(message(e))
      else notify(message(e), true)
    } finally {
      setSaving(false)
    }
    return false
  }
  async function load() {
    try {
      const value = await window.pier.readScript()
      if (value !== undefined) openScript(value)
    } catch (e) {
      notify(message(e), true)
    }
  }
  const runButton = (
    <>
      <button
        className="primary run"
        title={
          relational ? '按顺序执行选中语句或整个脚本 (Ctrl+Enter)' : '执行选中内容或全部文本 (Ctrl+Enter)'
        }
        onClick={() => run()}
        disabled={busy || tab.detached}
      >
        {busy ? <LoaderCircle className="spin" /> : <Play size={14} fill="currentColor" />}运行{' '}
        <kbd>Ctrl ↵</kbd>
      </button>
      {busy && (
        <button
          className="danger-text"
          title="停止当前执行中的任务"
          disabled={stopping}
          onClick={() => void stopTask()}
        >
          <Square size={13} fill="currentColor" />
          {stopping ? '停止中…' : '停止'}
        </button>
      )}
    </>
  )
  return (
    <>
      {login && (
        <Connection
          profiles={profiles}
          groupPaths={[]}
          initial={login}
          login
          close={() => ask(undefined)}
          finish={(next, _go, pw, sp) => changeTarget(next, pw, sp)}
        />
      )}
      {tab.detached && (
        <div className="read-reason">
          连接已断开。草稿仍可编辑、复制或另存为文件。请重新连接后在新标签中执行。
        </div>
      )}
      <div className={relational ? 'toolbar query-actions' : 'toolbar'}>
        {relational ? (
          <button onClick={newQuery} disabled={tab.detached}>
            <FilePlus2 />
            新建查询
          </button>
        ) : (
          runButton
        )}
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
        <button title="另存为 (Ctrl+S)" disabled={saving} onClick={() => save()}>
          <Save />
          {relational && '保存'}
        </button>
        {relational && (
          <div
            className="relative"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) list(false)
            }}
          >
            <button onClick={() => list(!snippets)}>
              <CodeXml />
              片段
              <ChevronDown size={12} />
            </button>
            {snippets && (
              <div className="popup">
                {Object.entries({
                  '查询前 100 行': 'SELECT * FROM table_name LIMIT 100;',
                  统计行数: 'SELECT COUNT(*) AS total FROM table_name;',
                  分组统计:
                    'SELECT column_name, COUNT(*) AS total\nFROM table_name\nGROUP BY column_name\nORDER BY total DESC;',
                  查看表清单:
                    p.kind === 'mysql'
                      ? 'SHOW TABLES;'
                      : "SELECT name FROM sqlite_schema WHERE type = 'table';",
                  数据库版本: p.kind === 'mysql' ? 'SELECT VERSION();' : 'SELECT sqlite_version();',
                }).map(([label, sql]) => (
                  <button key={label} onClick={() => snippet(sql)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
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
        {!relational && (
          <span className="db-label" title={p.name}>
            <Engine kind={p.kind} size={14} />
            {p.name}
          </span>
        )}
      </div>
      {relational && (
        <div className="toolbar sql-context">
          <label>
            <Engine kind={p.kind} size={15} />
            <select
              aria-label="当前连接"
              title={p.name}
              value={p.id}
              disabled={busy || tab.detached}
              onChange={(e) => chooseConnection(e.target.value)}
            >
              {profiles.filter(isSql).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} · {o.kind === 'mysql' ? 'MySQL' : 'SQLite'}
                </option>
              ))}
            </select>
          </label>
          <label>
            <Database size={15} />
            <select
              aria-label="当前数据库"
              title={p.database || '选择数据库'}
              value={p.kind === 'mysql' ? p.database : 'main'}
              disabled={busy || !!tab.detached || p.kind === 'sqlite'}
              onChange={(e) => {
                chooseDatabase(e.target.value)
                show(undefined)
                setScript(undefined)
                report('')
                bump((n) => n + 1)
              }}
            >
              {p.kind === 'mysql' ? (
                <>
                  <option disabled value="">
                    选择数据库
                  </option>
                  {schemas.map((o) => (
                    <option key={o.name}>{o.name}</option>
                  ))}
                </>
              ) : (
                <option value="main">main</option>
              )}
            </select>
          </label>
          <i />
          {runButton}
          <button title="查看执行计划" onClick={() => run(true)} disabled={busy || tab.detached}>
            <Route />
            解释
          </button>
        </div>
      )}
      <div className="split" ref={container}>
        <div className="editor-shell" style={{ height: height + '%' }}>
          <Editor
            tab={tab}
            active={active}
            appearance={editorAppearance}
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
        {script ? (
          <ScriptResults run={script} ms={ms} initialSize={tab.pageSize} notify={notify} locate={locate} />
        ) : (
          <Result
            initialSize={tab.pageSize}
            key={version}
            result={result}
            busy={busy}
            ms={ms}
            error={err}
            notify={notify}
          />
        )}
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
          <p>
            {tab.dirty && `「${tab.name}」有未保存的内容，关闭后将无法恢复。`}
            {busy &&
              `「${tab.name}」当前仍有查询在执行。选择「停止并关闭」会向数据库发送取消请求（写入操作请自行核对结果，不会自动重试）。`}
          </p>
          {saveError && <div className="error">{saveError}</div>}
          <footer>
            <button
              disabled={saving || stopping}
              onClick={async () => {
                if (busy) await stopTask()
                finishClose(true)
              }}
            >
              {busy ? (tab.dirty ? '停止并放弃更改' : '停止任务并关闭') : '放弃更改'}
            </button>
            <div className="grow" />
            <button
              disabled={saving || stopping}
              onClick={() => {
                setSaveError('')
                finishClose(false)
              }}
            >
              继续留在标签
            </button>
            {tab.dirty && (
              <button
                disabled={saving || stopping}
                className="primary"
                onClick={async () => {
                  if (busy) await stopTask()
                  await save(true)
                }}
              >
                <Save />
                保存并关闭
              </button>
            )}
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
            将从{' '}
            <b>
              {p.name}
              {p.kind === 'mysql' && p.database ? ' / ' + p.database : ''}
            </b>{' '}
            开始执行，可能修改数据或会话状态。请核对语句和目标连接。
          </p>
          {p.kind === 'mysql' && pending.statements.some(({ sql }) => /^USE\b/i.test(sql)) && (
            <p className="error">脚本包含 USE，后续语句将切换到指定的数据库执行。</p>
          )}
          {pending.statements.length > 1 && (
            <p>
              将在同一会话中依次执行 <b>{pending.statements.length} 条 SQL</b>
              。遇错停止，已执行的语句不会自动回滚。
            </p>
          )}
          <pre className="plan">{pending.text}</pre>
          <footer>
            <div className="grow" />
            <button onClick={() => open(undefined)}>取消</button>
            <button
              className="primary"
              onClick={() => {
                open(undefined)
                void execute(pending.text, pending.statements)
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
