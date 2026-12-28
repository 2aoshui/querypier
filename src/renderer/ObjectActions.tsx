import { createContext, useState, type MouseEvent } from 'react'
import {
  ArrowLeftRight,
  CodeXml,
  Columns3,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  Import,
  KeyRound,
  ListFilter,
  Plus,
  RefreshCw,
  Table2,
  TableProperties,
  Trash2,
  Eraser,
  Database,
  ClipboardCopy,
  SquareTerminal,
} from 'lucide-react'
import {
  dbTarget,
  isSql,
  message,
  inspect,
  type Notify,
  type TableDefaults,
  type TableRequest,
} from './model'
import type { MenuState, MenuEntry } from './ContextMenu'
import type { DbObject, Profile, DesignPlan, NewColumn, TableFormat } from '../shared/types'
import { Modal, Engine } from './Dialogs'

type Column = NonNullable<DbObject['columns']>[number]
export type ObjectAction =
  { p: Profile; op: 'create' } | { p: Profile; o: DbObject; op: 'clear' | 'data' | 'sql' }
export const ColumnContext = createContext<import('./SchemaCache').ReadColumns | undefined>(undefined)
export const ObjectContext = createContext<(e: MouseEvent, p: Profile, o?: DbObject, field?: Column) => void>(
  () => {},
)
export type ObjectProps = {
  defaults: TableDefaults
  connect: (p: Profile, o?: DbObject, query?: boolean, request?: TableRequest, field?: string) => void
  notify: Notify
  action: (a: ObjectAction) => void
  openSchema: (p: Profile, manual?: boolean) => void
  refresh: (id: string) => void
  readColumns: import('./SchemaCache').ReadColumns
  loadSchema: (id: string, database: string, force?: boolean) => Promise<void>
}

// Actions bind the clicked object and database, independently of the active tab.
export function objectItems(
  { defaults, connect, notify, action, openSchema, refresh, loadSchema, readColumns }: ObjectProps,
  p: Profile,
  o?: DbObject,
  field?: Column,
): MenuState['items'] {
  const copy = async (text: string | Promise<string>) => {
    try {
      await navigator.clipboard.writeText(await text)
      notify('已复制到剪贴板')
    } catch (e) {
      notify(message(e), true)
    }
  }
  const update: MenuEntry = {
    label: p.kind === 'mysql' ? '刷新库' : '刷新对象',
    icon: RefreshCw,
    run: () =>
      p.kind === 'mysql'
        ? loadSchema(p.id, p.database, true).catch((e) => notify(message(e), true))
        : refresh(p.id),
  }
  const create: MenuEntry = { label: '新建表', icon: FilePlus2, run: () => action({ op: 'create', p }) }
  const query: MenuEntry = { label: '新建查询', icon: SquareTerminal, run: () => openSchema(p, true) }
  if (!o)
    return [
      query,
      create,
      null,
      { label: '复制库名', icon: Database, run: () => copy(p.kind === 'mysql' ? p.database : 'main') },
      update,
    ]
  if (!isSql(p))
    return [
      { label: p.kind === 'redis' ? '打开键' : '查询索引', icon: SquareTerminal, run: () => connect(p, o) },
      { label: p.kind === 'redis' ? '复制键名' : '复制索引名', icon: Copy, run: () => copy(o.name) },
      { label: '复制查询命令', icon: CodeXml, run: () => copy(inspect(p, o, defaults)) },
      update,
    ]
  const sql = (column?: string) =>
    copy(
      p.kind === 'mysql'
        ? readColumns(p, o.name).then((info) => inspect(p, info, defaults, column))
        : inspect(p, o, defaults, column),
    )
  const table = o.type === 'table'
  const view = (view: TableRequest['view'], transfer?: TableRequest['transfer']) =>
    connect(p, o, false, { view, field: field?.name, transfer })
  if (field)
    return [
      { label: '定位到字段', icon: Columns3, run: () => view('字段') },
      { label: '查询此列', icon: ListFilter, run: () => connect(p, o, true, undefined, field.name) },
      null,
      { label: '复制字段名', icon: Copy, run: () => copy(field.name) },
      { label: '复制字段类型', icon: ClipboardCopy, run: () => copy(field.type) },
      { label: '复制查询 SQL', icon: CodeXml, run: () => sql(field.name) },
    ]
  const result: MenuState['items'] = [
    { label: table ? '打开表' : '打开视图', icon: Table2, run: () => view('数据') },
    { label: table ? '编辑表结构' : '查看字段', icon: TableProperties, run: () => view('字段') },
  ]
  if (table) result.push({ label: '编辑索引', icon: KeyRound, run: () => view('索引') })
  result.push(
    { label: '查看 DDL', icon: FileCode2, run: () => view('DDL') },
    { label: '查询数据', icon: SquareTerminal, hint: '双击', run: () => connect(p, o, true) },
  )
  if (table) result.push(create)
  result.push(
    null,
    { label: table ? '复制表名' : '复制视图名', icon: Copy, run: () => copy(o.name) },
    { label: '复制查询 SQL', icon: CodeXml, run: () => sql() },
    {
      label: '复制 DDL',
      icon: ClipboardCopy,
      run: () => copy(window.pier.details(dbTarget(p), o.name).then((r) => r.ddl)),
    },
    null,
  )
  if (table) result.push({ label: '导入数据', icon: Import, run: () => view('数据', 'import') })
  result.push(
    {
      label: table ? '导出表数据' : '导出视图数据',
      hint: 'CSV / JSON',
      icon: Download,
      run: () => action({ op: 'data', p, o }),
    },
    {
      label: table ? '导出表结构' : '导出视图定义',
      hint: 'SQL',
      icon: FileCode2,
      run: () => action({ op: 'sql', p, o }),
    },
  )
  if (table)
    result.push(
      { label: '结构同步', icon: ArrowLeftRight, run: () => view('字段', 'schema') },
      { label: '数据同步', icon: ArrowLeftRight, run: () => view('数据', 'data') },
    )
  result.push(update)
  if (table)
    result.push(null, {
      label: '清空表',
      icon: Eraser,
      danger: true,
      run: () => action({ op: 'clear', p, o }),
    })
  return result
}

export function ObjectDialog({
  action,
  notify,
  close,
  changed,
}: {
  action: ObjectAction
  notify: Notify
  close: () => void
  changed: (p: Profile, name: string, created: boolean) => void
}) {
  const { p, op } = action
  const mysql = p.kind === 'mysql',
    create = op === 'create',
    clear = op === 'clear'
  const [name, rename] = useState(action.op === 'create' ? '' : action.o.name)
  const db = mysql ? p.database : 'main'
  const qualified = db + '.' + name
  const [cols, set] = useState<NewColumn[]>([
    { name: 'id', type: mysql ? 'BIGINT' : 'INTEGER', primary: true, notNull: true, auto: true },
  ])
  const [format, pick] = useState<TableFormat>(op === 'sql' ? 'sql' : 'csv')
  const [plan, show] = useState<DesignPlan>()
  const [confirmation, confirm] = useState('')
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const title = create ? '新建表' : clear ? '清空表' : op === 'data' ? '导出全部数据' : '导出结构 SQL'
  const column = (i: number, patch: Partial<NewColumn>) =>
    set(cols.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  async function run() {
    if (busy || (clear && plan && confirmation !== qualified)) return
    wait(true)
    report('')
    try {
      const target = dbTarget(p)
      if (op === 'data' || op === 'sql') {
        const result = await window.pier.exportTable(target, name, format)
        if (!result) return
        notify((format === 'sql' ? '已导出结构' : '已导出 ' + result.rows + ' 行') + ' · ' + result.path)
        close()
        return
      }
      const result = await window.pier.changeTable(
        target,
        create ? { op: 'create', name, columns: cols } : { op: 'clear', name },
        plan?.fingerprint,
      )
      if (!plan) {
        show(result)
        return
      }
      notify(create ? '已新建表 ' + qualified : qualified + ' 已清空 · 删除 ' + result.rowCount + ' 行')
      close()
      changed(p, name, create)
    } catch (e) {
      report(message(e))
      show(undefined)
      confirm('')
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title={title} close={close} busy={busy} wide={create}>
      <fieldset className="table-operation" disabled={busy}>
        <div className="row-target">
          <Engine kind={p.kind} />
          {p.name}
          <span>/</span>
          {db}
          {name && (
            <>
              <span>/</span>
              <b>{name}</b>
            </>
          )}
        </div>
        {plan ? (
          <>
            <pre className="design-preview">{plan.statements.join(';\n') + ';'}</pre>
            {clear && (
              <>
                <div className="design-warn">
                  <strong>将删除 {plan.rowCount} 行。</strong> {plan.warning}
                </div>
                <label>
                  输入完整名称 {qualified} 确认清空
                  <input
                    aria-label="确认库名和表名"
                    autoComplete="off"
                    value={confirmation}
                    onChange={(e) => confirm(e.target.value)}
                  />
                </label>
              </>
            )}
            {create && mysql && <p>MySQL 建表语句会自动提交。</p>}
          </>
        ) : create ? (
          <>
            <label>
              表名
              <input
                aria-label="新表名称"
                autoFocus
                maxLength={64}
                placeholder="例如 order_items"
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <div className="new-columns">
              <div>
                <b>字段名</b>
                <b>数据类型</b>
                <b>主键</b>
                <b>非空</b>
                <b>自增</b>
              </div>
              {cols.map((c, i) => (
                <div key={i}>
                  <input
                    aria-label={'字段名 ' + (i + 1)}
                    maxLength={64}
                    value={c.name}
                    onChange={(e) => column(i, { name: e.target.value })}
                  />
                  <input
                    aria-label={'数据类型 ' + (i + 1)}
                    list="new-field-types"
                    value={c.type}
                    onChange={(e) => column(i, { type: e.target.value })}
                  />
                  <input
                    aria-label={'主键 ' + (i + 1)}
                    type="checkbox"
                    checked={c.primary}
                    onChange={(e) =>
                      column(i, { primary: e.target.checked, auto: e.target.checked && c.auto })
                    }
                  />
                  <input
                    aria-label={'非空 ' + (i + 1)}
                    type="checkbox"
                    disabled={c.primary}
                    checked={c.primary || c.notNull}
                    onChange={(e) => column(i, { notNull: e.target.checked })}
                  />
                  <input
                    aria-label={'自增 ' + (i + 1)}
                    type="checkbox"
                    checked={c.auto}
                    onChange={(e) =>
                      column(i, { auto: e.target.checked, primary: e.target.checked || c.primary })
                    }
                  />
                  <button
                    className="icon"
                    title="移除字段"
                    disabled={cols.length === 1}
                    onClick={() => set(cols.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </div>
            <datalist id="new-field-types">
              {[
                'INTEGER',
                'BIGINT',
                'VARCHAR(255)',
                'TEXT',
                'DECIMAL(12,2)',
                'DATETIME',
                'DATE',
                'BOOLEAN',
                'BLOB',
                'JSON',
              ].map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
            <button
              className="outline"
              onClick={() =>
                set([
                  ...cols,
                  {
                    name: '',
                    type: mysql ? 'VARCHAR(255)' : 'TEXT',
                    primary: false,
                    auto: false,
                    notNull: false,
                  },
                ])
              }
            >
              <Plus />
              添加字段
            </button>
          </>
        ) : clear ? (
          <p>下一步将核对表定义和行数。预览不会修改数据。</p>
        ) : op === 'data' ? (
          <>
            <label>
              文件格式
              <select
                aria-label="文件格式"
                value={format}
                onChange={(e) => pick(e.target.value as TableFormat)}
              >
                <option value="csv">CSV · UTF-8</option>
                <option value="json">JSON · 对象数组</option>
              </select>
            </label>
            <p>导出全部行和列，不受分页、筛选或隐藏列影响。二进制值保存为十六进制文本。</p>
          </>
        ) : (
          <p>使用数据库返回的建表或视图定义，包含表索引，不含数据。</p>
        )}
        {error && <p className="error">{error}</p>}
      </fieldset>
      <footer>
        <button className="outline" disabled={busy} onClick={close}>
          取消
        </button>
        <div className="grow" />
        {plan && (
          <button
            disabled={busy}
            onClick={() => {
              show(undefined)
              confirm('')
            }}
          >
            上一步
          </button>
        )}
        <button
          className={'primary' + (plan && clear ? ' danger-confirm' : '')}
          disabled={
            busy ||
            (create && (!name.trim() || cols.some((c) => !c.name.trim() || !c.type.trim()))) ||
            !!(clear && plan && (confirmation !== qualified || plan.rowCount === '0'))
          }
          onClick={run}
        >
          {busy
            ? '处理中…'
            : plan
              ? clear
                ? '确认清空'
                : '确认建表'
              : create || clear
                ? '预览 SQL'
                : '选择保存位置'}
        </button>
      </footer>
    </Modal>
  )
}
