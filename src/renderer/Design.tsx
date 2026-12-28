import { useEffect, useState } from 'react'
import {
  Plus,
  Pencil,
  Trash2,
  KeyRound,
  Columns3,
  Layers,
  ArrowUp,
  ArrowDown,
  X,
  Check,
  ArrowLeft,
  LockKeyhole,
  CodeXml,
} from 'lucide-react'
import type {
  DesignChange,
  DesignPlan,
  Profile,
  TablePage,
  TableDetails,
  Field,
  DbObject,
} from '../shared/types'
import { dbTarget, message, type Notify } from './model'
import { Modal, Engine } from './Dialogs'

type Props = {
  request?: import('./model').TableRequest
  metadata?: DbObject
  profile: Profile
  table: string
  page: TablePage
  view: boolean
  notify: Notify
  changed: () => void
}
type Index = TableDetails['indexes'][number]
const labels = {
  addColumn: '新增字段',
  editColumn: '编辑字段',
  dropColumn: '删除字段',
  addIndex: '新增索引',
  editIndex: '编辑索引',
  dropIndex: '删除索引',
}
export function indexChange(i?: Index): DesignChange {
  return {
    op: i ? 'editIndex' : 'addIndex',
    original: i?.name,
    name: i?.name ?? '',
    columns: i?.columns ?? [],
    unique: i?.unique ?? false,
  }
}
export function Design({ request, metadata, profile, table, page, view, notify, changed }: Props) {
  const [mode, select] = useState<'字段' | '索引' | 'DDL'>('字段')
  useEffect(() => {
    if (request && request.view !== '数据') select(request.view)
  }, [request])
  const [target, edit] = useState<DesignChange>()
  const [info, show] = useState<TableDetails>()
  const [error, report] = useState('')
  useEffect(() => {
    let live = true
    show(undefined)
    report('')
    window.pier
      .details(dbTarget(profile), table)
      .then((result) => {
        if (live) show(result)
      })
      .catch((e) => {
        if (live) report(message(e))
      })
    return () => {
      live = false
    }
  }, [profile.id, profile.database, table, page, metadata])
  const mysql = profile.kind === 'mysql'
  function column(f?: Field) {
    edit({
      op: f ? 'editColumn' : 'addColumn',
      original: f?.name,
      name: f?.name || '',
      type: f?.type || (mysql ? 'VARCHAR(255)' : 'TEXT'),
      notNull: !!f?.notNull,
      defaultMode:
        f?.defaultValue == null ? 'none' : f.extra?.includes('DEFAULT_GENERATED') ? 'now' : 'literal',
      value: String(f?.defaultValue ?? ''),
      comment: f?.comment ?? '',
    })
  }
  function index(i?: Index) {
    edit(indexChange(i))
  }
  return (
    <>
      <div className="row-actions design-actions">
        <button className={mode === '字段' ? 'picked' : ''} onClick={() => select('字段')}>
          <Columns3 />
          字段 <small>{page.fields.length}</small>
        </button>
        {!view && (
          <button className={mode === '索引' ? 'picked' : ''} onClick={() => select('索引')}>
            <Layers />
            索引 <small>{info?.indexes.length}</small>
          </button>
        )}
        <button className={mode === 'DDL' ? 'picked' : ''} onClick={() => select('DDL')}>
          <CodeXml />
          DDL
        </button>
        <div className="grow" />
        {!view && mode !== 'DDL' && (
          <button className="row-add" onClick={() => (mode === '字段' ? column() : index())}>
            <Plus />
            {mode === '字段' ? '新增字段' : '新增索引'}
          </button>
        )}
        {mode === 'DDL' && info && (
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(info.ddl)
                .then(() => notify('已复制 DDL'))
                .catch((e) => notify(message(e), true))
            }
          >
            复制 DDL
          </button>
        )}
      </div>
      {(error || info?.error) && <p className="error">{error || info?.error}</p>}
      {mode === 'DDL' ? (
        <pre className="design-ddl">{info?.ddl}</pre>
      ) : (
        <div className="grid-scroll">
          {mode === '字段' ? (
            <table className="schema-table">
              <thead>
                <tr>
                  {[
                    '#',
                    '字段名',
                    '数据类型',
                    '主键顺序',
                    '非空',
                    '默认值',
                    '属性',
                    ...(mysql ? ['注释'] : []),
                    ...(view ? [] : ['操作']),
                  ].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.fields.map((f, i) => {
                  const locked = f.pk > 0 || f.generated || f.auto
                  return (
                    <tr
                      key={f.name}
                      className={request?.field === f.name ? 'located' : ''}
                      ref={(el) => {
                        if (el && request?.field === f.name) el.scrollIntoView({ block: 'center' })
                      }}
                      onDoubleClick={() => !view && !locked && column(f)}
                    >
                      <td className="ordinal">{i + 1}</td>
                      <td>
                        {!!f.pk && <KeyRound size={13} />} {f.name}
                      </td>
                      <td>{f.type || '—'}</td>
                      <td>{f.pk || '—'}</td>
                      <td>{f.notNull ? '是' : '否'}</td>
                      <td>{f.defaultValue === '' ? "''" : (f.defaultValue ?? '—')}</td>
                      <td>{f.extra || (f.generated ? '生成列' : f.auto ? '自动编号' : '—')}</td>
                      {mysql && <td title={f.comment}>{f.comment || '—'}</td>}
                      {!view && (
                        <td className="design-buttons">
                          {locked ? (
                            <span title="主键、自增或生成列受保护">
                              <LockKeyhole size={13} /> 只读
                            </span>
                          ) : (
                            <>
                              <button aria-label={'编辑字段 ' + f.name} onClick={() => column(f)}>
                                <Pencil />
                                编辑
                              </button>
                              <button
                                aria-label={'删除字段 ' + f.name}
                                className="remove-row"
                                onClick={() => edit({ op: 'dropColumn', original: f.name })}
                              >
                                <Trash2 />
                                删除
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <>
              <table className="schema-table">
                <thead>
                  <tr>
                    {['#', '索引名', '类型', '索引字段（按顺序）', '操作'].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {info?.indexes.map((item, i) => (
                    <tr key={item.name} onDoubleClick={() => !item.locked && index(item)}>
                      <td className="ordinal">{i + 1}</td>
                      <td>{item.name}</td>
                      <td>{item.name === 'PRIMARY' ? '主键' : item.unique ? '唯一' : '普通'}</td>
                      <td title={item.columns.join(', ')}>{item.columns.join('  →  ')}</td>
                      <td className="design-buttons">
                        {item.locked ? (
                          <span title="主键、约束或含特殊属性的索引需使用 SQL 修改">
                            <LockKeyhole size={13} /> 只读
                          </span>
                        ) : (
                          <>
                            <button aria-label={'编辑索引 ' + item.name} onClick={() => index(item)}>
                              <Pencil />
                              编辑
                            </button>
                            <button
                              aria-label={'删除索引 ' + item.name}
                              className="remove-row"
                              onClick={() => edit({ op: 'dropIndex', original: item.name })}
                            >
                              <Trash2 />
                              删除
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {info && !info.indexes.length && (
                <div className="empty">此表没有独立索引，可点击「新增索引」创建</div>
              )}
            </>
          )}
        </div>
      )}
      {target && (
        <DesignEditor
          initial={target}
          profile={profile}
          table={table}
          fields={page.columns}
          close={() => edit(undefined)}
          saved={() => {
            edit(undefined)
            notify(table + ' · ' + labels[target.op] + '成功')
            changed()
          }}
        />
      )}
    </>
  )
}

export function DesignEditor({
  initial,
  profile,
  table,
  fields,
  close,
  saved,
}: {
  initial: DesignChange
  profile: Profile
  table: string
  fields: string[]
  close: () => void
  saved: () => void
}) {
  const [c, set] = useState(initial)
  const [plan, show] = useState<DesignPlan>()
  const [error, report] = useState('')
  const [confirm, mark] = useState(false)
  const [busy, wait] = useState(false)
  const mysql = profile.kind === 'mysql'
  const rename = !mysql && c.op === 'editColumn'
  const drop = c.op === 'dropColumn' || c.op === 'dropIndex'
  async function execute() {
    if (busy) return
    wait(true)
    report('')
    try {
      const result = await window.pier.design(dbTarget(profile), table, c, plan?.fingerprint)
      if (plan) saved()
      else show(result)
    } catch (e) {
      report(message(e))
      show(undefined)
      mark(false)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title={labels[c.op]} close={close} busy={busy}>
      <fieldset disabled={busy}>
        <div className="row-target">
          <Engine kind={profile.kind} />
          {profile.name}
          <span>/</span>
          {mysql ? profile.database : 'main'}
          <span>/</span>
          <b>{table}</b>
        </div>
        {plan ? (
          <>
            <pre className="design-preview">{plan.statements.join(';\n') + ';'}</pre>
            {mysql && <p>MySQL 结构变更会自动提交，执行后无法通过回滚撤销。</p>}
            {plan.warning && (
              <>
                <div className="design-warn">{plan.warning}</div>
                <label className="design-check">
                  <input type="checkbox" checked={confirm} onChange={(e) => mark(e.target.checked)} />
                  已核对影响，确认继续
                </label>
              </>
            )}
          </>
        ) : 'columns' in c ? (
          <>
            <div className="two">
              <label>
                索引名
                <input
                  autoFocus
                  value={c.name}
                  maxLength={64}
                  onChange={(e) => set({ ...c, name: e.target.value })}
                />
              </label>
              <label>
                索引类型
                <select
                  value={c.unique ? 'unique' : 'regular'}
                  onChange={(e) => set({ ...c, unique: e.target.value === 'unique' })}
                >
                  <option value="regular">普通索引</option>
                  <option value="unique">唯一索引</option>
                </select>
              </label>
            </div>
            <label>
              索引字段
              <select
                aria-label="添加索引字段"
                value=""
                onChange={(e) => set({ ...c, columns: [...c.columns, e.target.value] })}
              >
                <option value="" disabled>
                  选择要添加的字段…
                </option>
                {fields
                  .filter((x) => !c.columns.includes(x))
                  .map((x) => (
                    <option key={x}>{x}</option>
                  ))}
              </select>
            </label>
            <div className="index-order">
              {c.columns.map((name, i) => {
                function move(to: number) {
                  if (!('columns' in c)) return
                  const cols = c.columns.slice()
                  cols.splice(i, 1)
                  cols.splice(to, 0, name)
                  set({ ...c, columns: cols })
                }
                return (
                  <div key={name}>
                    <small>{i + 1}</small>
                    <code>{name}</code>
                    <div className="grow" />
                    <button title="上移" disabled={i === 0} onClick={() => move(i - 1)}>
                      <ArrowUp />
                    </button>
                    <button title="下移" disabled={i === c.columns.length - 1} onClick={() => move(i + 1)}>
                      <ArrowDown />
                    </button>
                    <button
                      title="移除字段"
                      onClick={() => set({ ...c, columns: c.columns.filter((x) => x !== name) })}
                    >
                      <X />
                    </button>
                  </div>
                )
              })}
            </div>
            <p>复合索引按以上字段顺序建立。唯一索引要求现有记录符合唯一约束。</p>
          </>
        ) : 'type' in c ? (
          <>
            <div className="two">
              <label>
                字段名
                <input
                  autoFocus
                  maxLength={64}
                  value={c.name}
                  onChange={(e) => set({ ...c, name: e.target.value })}
                />
              </label>
              <label>
                数据类型
                <input
                  disabled={rename}
                  value={c.type}
                  list="design-types"
                  onChange={(e) => set({ ...c, type: e.target.value })}
                />
              </label>
              <datalist id="design-types">
                {(mysql
                  ? [
                      'VARCHAR(255)',
                      'INT',
                      'BIGINT',
                      'DECIMAL(12,2)',
                      'DOUBLE',
                      'TEXT',
                      'DATE',
                      'DATETIME',
                      'TIMESTAMP',
                      'JSON',
                      'BOOLEAN',
                    ]
                  : ['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'BLOB']
                ).map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </div>
            {rename ? (
              <p>SQLite 可直接重命名字段。更改类型、默认值或约束需要重建表。</p>
            ) : (
              <>
                <div className="two">
                  <label>
                    默认值
                    <select
                      value={c.defaultMode}
                      onChange={(e) => set({ ...c, defaultMode: e.target.value as typeof c.defaultMode })}
                    >
                      <option value="none">无显式默认值</option>
                      <option value="literal">指定值</option>
                      {mysql && <option value="now">当前时间</option>}
                    </select>
                  </label>
                  {c.defaultMode === 'literal' && (
                    <label>
                      指定值
                      <input
                        value={c.value}
                        placeholder="留空表示空字符串"
                        onChange={(e) => set({ ...c, value: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                {mysql && (
                  <label>
                    字段注释
                    <input value={c.comment} onChange={(e) => set({ ...c, comment: e.target.value })} />
                  </label>
                )}
                <label className="design-check">
                  <input
                    type="checkbox"
                    checked={c.notNull}
                    onChange={(e) => set({ ...c, notNull: e.target.checked })}
                  />
                  非空 · NOT NULL
                </label>
              </>
            )}
          </>
        ) : (
          <p>
            即将{labels[c.op]} <b>{c.original}</b>。请先预览 SQL 并核对目标。
          </p>
        )}
        {error && <div className="error">{error}</div>}
        <footer>
          {plan && (
            <button
              onClick={() => {
                show(undefined)
                mark(false)
              }}
            >
              <ArrowLeft />
              返回
            </button>
          )}
          <div className="grow" />
          <button onClick={close}>取消</button>
          <button
            className={plan && drop ? 'danger' : 'primary'}
            disabled={!!plan?.warning && !confirm}
            onClick={execute}
          >
            {plan ? <Check /> : <CodeXml />}
            {busy ? '处理中…' : plan ? '确认执行' : '预览 SQL'}
          </button>
        </footer>
      </fieldset>
    </Modal>
  )
}
