import { useState, useRef, useEffect } from 'react'
import {
  Table2,
  Columns3,
  SquareCode,
  RefreshCw,
  ArrowLeftRight,
  FileUp,
  Plus,
  Pencil,
  Trash2,
  KeyRound,
  Search,
  ArrowUp,
  ArrowDown,
  ChevronRight,
  ChevronLeft,
  ChevronsLeft,
  X,
  LockKeyhole,
  LoaderCircle,
  AlertCircle,
} from 'lucide-react'
import type { Browse, DbObject, Profile, TablePage } from '../shared/types'
import type { Ensure, Notify } from './model'
import { message, dbTarget, pageSizes, type TableDefaults } from './model'
import { TableTools, tools, type Tool } from './TableTools'
import { Design } from './Design'
import './design.css'
import { Transfer } from './Dialogs'
import { RowDialog, type Edit } from './RowDialog'
import { CellDisplay, ExportMenu } from './Result'
import { useVirtualRows } from './useVirtualRows'

interface Props {
  request?: import('./model').TableRequest
  revision?: number
  remember: (object: DbObject) => void
  defaults: TableDefaults
  profile: Profile
  table: string
  objects: DbObject[]
  profiles: Profile[]
  notify: Notify
  refresh: (id: string, database?: string) => Promise<void>
  ensure: Ensure
  online: string[]
  query: () => void
}

export function TableBrowser({
  defaults,
  request,
  revision,
  remember,
  profile,
  table,
  objects,
  profiles,
  notify,
  refresh,
  ensure,
  online,
  query,
}: Props) {
  const [options, update] = useState<Browse>({ table, ...defaults, offset: 0 })
  const [filter, search] = useState('')
  const [field, choose] = useState('')
  const [page, show] = useState<TablePage>()
  const [error, report] = useState('')
  const [tool, openTool] = useState<Tool>()
  const [hidden, hide] = useState<string[]>([])
  const [schema, toggle] = useState(!!request && request.view !== '数据')
  const [busy, wait] = useState(false)
  const [active, select] = useState<number>()
  const [edit, open] = useState<Edit>()
  const [action, transfer] = useState<'data' | 'schema' | 'import'>()
  const seq = useRef(0)
  const rowsLoaded = useRef(false)
  const [previous, setPrevious] = useState<number[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const id = profile.id
  const current = active !== undefined ? page?.rows[active] : undefined
  const canWrite = page && !page.readonly && !busy
  const canEdit = canWrite && !!current && !page.fields.some((f, i) => f.pk && current[i] === null)
  const win = useVirtualRows(scroller, !schema ? page?.rows.length || 0 : 0, 30, 80, 12)
  async function load(next: Browse, history = previous, schemaOnly = false) {
    const reqId = ++seq.current
    wait(true)
    report('')
    select(undefined)
    try {
      const data = await window.pier.browse(dbTarget(profile), schemaOnly ? { ...next, schemaOnly: true } : next)
      if (reqId !== seq.current) return
      if (!schemaOnly && !data.rows.length && next.offset > 0) return void load({ ...next, offset: 0 })
      rowsLoaded.current = !schemaOnly
      setPrevious(next.offset && !schemaOnly ? history : [])
      show(data)
      if (profile.kind === 'mysql')
        remember({
          name: table,
          type: 'table',
          columns: data.fields.map((c) => ({
            name: c.name,
            type: c.type,
            primary: c.pk > 0,
            ...(c.pk ? { primaryOrder: c.pk } : {}),
            ...(c.comment ? { comment: c.comment } : {}),
          })),
        })
      if (!schemaOnly) {
        update(next)
        if (scroller.current) scroller.current.scrollTop = 0
      }
    } catch (e) {
      if (reqId === seq.current) {
        report(message(e))
        if (!schemaOnly) rowsLoaded.current = false
        show(undefined)
      }
    } finally {
      if (reqId === seq.current) wait(false)
    }
  }
  useEffect(() => {
    const wantSchemaOnly = !!request && request.view !== '数据'
    rowsLoaded.current = false
    void load(options, [], wantSchemaOnly)
    return () => {
      seq.current++
    }
  }, [id, table, revision])
  useEffect(() => {
    if (!request) return
    const wantSchema = request.view !== '数据'
    toggle(wantSchema)
    if (wantSchema && (!page || error)) void load(options, previous, true)
    else if (!wantSchema && !rowsLoaded.current) void load(options)
    if (request.transfer) transfer(request.transfer)
  }, [request])
  function switchView(toSchema: boolean) {
    toggle(toSchema)
    if (toSchema) {
      if (!page || error) void load(options, previous, true)
    } else if (!rowsLoaded.current || error) {
      void load(options)
    }
  }
  function apply() {
    void load({ ...options, offset: 0, search: filter, field })
  }
  function reset() {
    openTool(undefined)
    hide([])
    search('')
    choose('')
    void load({ table, offset: 0, limit: options.limit, desc: defaults.desc }, [], schema)
  }
  const original = objects.find((o) => o.name === table)
  const next = page?.rows.length || 0
  const visibleColCount = (page ? page.fields.filter((f) => !hidden.includes(f.name)).length : 0) + 1
  return (
    <section className="table-view" aria-label={'数据表 ' + table}>
      <div className="toolbar view-tabs">
        <button className={!schema ? 'picked' : ''} onClick={() => switchView(false)}>
          <Table2 />
          数据
        </button>
        <button className={schema ? 'picked' : ''} onClick={() => switchView(true)}>
          <Columns3 />
          结构
        </button>
        <i />
        <button onClick={query}>
          <SquareCode />
          SQL 查询
        </button>
        <button
          disabled={busy}
          onClick={() => {
            void load({ ...options, refresh: true }, previous, schema)
            void refresh(id, profile.database)
          }}
        >
          <RefreshCw className={busy ? 'spin' : ''} />
          刷新
        </button>
        <div className="grow" />
        {original?.type === 'table' && (
          <>
            <button onClick={() => transfer('import')}>
              <FileUp />
              导入
            </button>
            <button onClick={() => transfer('data')}>
              <ArrowLeftRight />
              同步
            </button>
          </>
        )}
        {page && !schema && <ExportMenu grid={page} notify={notify} label="导出本页" />}
      </div>
      {!schema && (
        <div className="row-actions">
          <button disabled={!canWrite} className="row-add" onClick={() => open({ op: 'insert' })}>
            <Plus />
            新增记录
          </button>
          <button disabled={!canEdit} onClick={() => open({ op: 'update', original: current })}>
            <Pencil />
            编辑
          </button>
          <button
            disabled={!canEdit}
            className="remove-row"
            onClick={() => open({ op: 'delete', original: current })}
          >
            <Trash2 />
            删除
          </button>
          {page &&
            (Object.keys(tools) as Tool[]).map((k) => {
              const Icon = tools[k]
              const count = k === '筛选' ? options.rules?.length : k === '列' ? hidden.length : 0
              return (
                <button
                  key={k}
                  aria-expanded={tool === k}
                  className={tool === k || count || (k === '排序' && options.sort) ? 'picked' : ''}
                  onClick={() => openTool(tool === k ? undefined : k)}
                >
                  <Icon />
                  {k}
                  {!!count && <small>{count}</small>}
                </button>
              )
            })}
          <div className="grow" />
          <form
            className="table-search"
            onSubmit={(e) => {
              e.preventDefault()
              apply()
            }}
          >
            <select value={field} aria-label="筛选字段" onChange={(e) => choose(e.target.value)}>
              <option value="">全部字段</option>
              {page?.columns.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <input
              value={filter}
              aria-label="筛选整张表"
              placeholder="输入关键词，回车筛选"
              onChange={(e) => search(e.target.value)}
              maxLength={512}
            />
            {(filter || options.search) && (
              <button type="button" title="清除筛选" onClick={reset}>
                <X />
              </button>
            )}
            <button type="submit" title="应用筛选" disabled={busy}>
              <Search />
            </button>
          </form>
        </div>
      )}
      {!schema && page && tool && (
        <TableTools
          defaultDesc={defaults.desc}
          key={tool}
          mode={tool}
          options={options}
          columns={page.columns}
          apply={(changes) => void load({ ...options, ...changes, offset: 0 })}
          hidden={hidden}
          hide={hide}
          busy={busy}
        />
      )}
      {!schema && page?.readonly && (
        <div className="read-reason">
          <LockKeyhole size={13} />
          {page.readonly}
        </div>
      )}
      {error ? (
        <div className="empty error">
          <AlertCircle />
          {error}
          <button className="outline" onClick={reset}>
            重新加载
          </button>
        </div>
      ) : !page ? (
        <div className="empty">
          <LoaderCircle className="spin" />
          加载中…
        </div>
      ) : schema ? (
        <Design
          request={request}
          metadata={original}
          profile={profile}
          table={table}
          page={page}
          view={original?.type === 'view'}
          notify={notify}
          changed={() => {
            reset()
            void refresh(id, profile.database)
          }}
        />
      ) : (
        <>
          <div className="grid-scroll table-data" ref={scroller}>
            <table>
              <thead>
                <tr>
                  <th className="ordinal">#</th>
                  {page.fields.map((f) =>
                    hidden.includes(f.name) ? null : (
                      <th
                        key={f.name}
                        title={f.type}
                        onClick={() =>
                          void load({
                            ...options,
                            offset: 0,
                            sort: f.name,
                            desc: options.sort === f.name || (!options.sort && f.pk) ? !options.desc : false,
                          })
                        }
                      >
                        <span>
                          {!!f.pk && <KeyRound size={13} />}
                          {f.name}
                          {(options.sort ? options.sort === f.name : !!f.pk) &&
                            (options.desc ? <ArrowDown /> : <ArrowUp />)}
                        </span>
                        <small>{f.type || '—'}</small>
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {win.topPad > 0 && (
                  <tr aria-hidden="true" className="virtual-spacer">
                    <td colSpan={visibleColCount} style={{ height: win.topPad, padding: 0, border: 0 }} />
                  </tr>
                )}
                {page.rows.slice(win.start, win.end).map((row, offset) => {
                  const i = win.start + offset
                  return (
                    <tr key={i} onClick={() => select(i)} className={i === active ? 'active-row' : ''}>
                      <td className="ordinal">{options.offset + i + 1}</td>
                      {row.map((value, j) =>
                        hidden.includes(page.columns[j]) ? null : (
                          <td
                            key={j}
                            title={String(value)}
                            onDoubleClick={() => {
                              if (canWrite && !page.fields.some((f, k) => f.pk && row[k] === null))
                                open({ op: 'update', original: row, focus: j })
                              else
                                void navigator.clipboard
                                  .writeText(value == null ? '' : String(value))
                                  .then(() => notify('已复制'))
                                  .catch((e) => notify(message(e), true))
                            }}
                          >
                            <CellDisplay value={value} name={page.columns[j]} />
                          </td>
                        ),
                      )}
                    </tr>
                  )
                })}
                {win.bottomPad > 0 && (
                  <tr aria-hidden="true" className="virtual-spacer">
                    <td colSpan={visibleColCount} style={{ height: win.bottomPad, padding: 0, border: 0 }} />
                  </tr>
                )}
              </tbody>
            </table>
            {!next && (
              <div className="empty">
                {options.search || options.rules?.length ? '未找到匹配记录' : '表中暂无数据'}
              </div>
            )}
          </div>
          <div className="pagination">
            {!!options.rules?.length && (
              <span className="active-filter">
                {options.rules.length} 条条件 · {options.combine === 'any' ? '任一满足' : '全部满足'}
              </span>
            )}
            {options.search && <span className="active-filter">筛选中 · {options.field || '全部字段'}</span>}
            <span>
              {next ? options.offset + 1 : 0} – {options.offset + next} 行
            </span>
            <span className="edit-hint">
              {!page.readonly &&
                (active === undefined
                  ? '双击单元格编辑记录'
                  : '已选中第 ' + (options.offset + active + 1) + ' 行')}
            </span>
            <div className="grow" />
            <select
              value={options.limit}
              aria-label="表格每页行数"
              onChange={(e) => void load({ ...options, offset: 0, limit: Number(e.target.value) })}
            >
              {pageSizes.map((n) => (
                <option key={n} value={n}>
                  {n} 行 / 页
                </option>
              ))}
            </select>
            <button
              className="icon"
              title="回到第一页"
              disabled={!options.offset || busy}
              onClick={() => void load({ ...options, offset: 0 })}
            >
              <ChevronsLeft />
            </button>
            <button
              className="icon"
              title="上一页"
              disabled={!options.offset || busy}
              onClick={() => void load({ ...options, offset: previous.at(-1) ?? 0 }, previous.slice(0, -1))}
            >
              <ChevronLeft />
            </button>
            <span>第 {previous.length + 1} 页</span>
            <button
              className="icon"
              title="下一页"
              disabled={!page.more || busy}
              onClick={() =>
                void load({ ...options, offset: options.offset + next }, [...previous, options.offset])
              }
            >
              <ChevronRight />
            </button>
          </div>
        </>
      )}
      {edit && page && (
        <RowDialog
          profile={profile}
          table={table}
          page={page}
          edit={edit}
          close={() => open(undefined)}
          saved={() => {
            open(undefined)
            void load(options)
          }}
          notify={notify}
        />
      )}
      {action && (
        <Transfer
          source={profile}
          profiles={profiles}
          tables={objects}
          table={table}
          notify={notify}
          refresh={refresh}
          ensure={ensure}
          online={online}
          close={() => {
            transfer(undefined)
            if (action === 'import') void load(options)
          }}
          mode={action}
        />
      )}
    </section>
  )
}
