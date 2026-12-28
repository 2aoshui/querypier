import { useState, useRef, useEffect } from 'react'
import { ArrowRight, ArrowLeft, Check, KeyRound, LockKeyhole, Trash2, RotateCcw } from 'lucide-react'
import type { Cell, TablePage, WriteRow, Profile } from '../shared/types'
import { dbTarget } from './model'
import { Modal, Engine } from './Dialogs'
import { message, type Notify } from './model'

type Edit = { op: 'insert' | 'update' | 'delete'; original?: Cell[]; focus?: number }
type Props = {
  profile: Profile
  table: string
  page: TablePage
  edit: Edit
  close: () => void
  saved: () => void
  notify: Notify
}
const labels = { insert: '新增记录', update: '编辑记录', delete: '删除记录' }
function display(value: Cell | undefined) {
  return value === null ? (
    <em>NULL</em>
  ) : value === undefined ? (
    <em>使用默认值</em>
  ) : value === '' ? (
    <em>空字符串</em>
  ) : (
    String(value)
  )
}
export function RowDialog({ profile, table, page, edit, close, saved, notify }: Props) {
  const { op, original, focus } = edit
  const insert = op === 'insert'
  const [patch, setPatch] = useState<Map<number, Cell>>(new Map())
  const [review, showReview] = useState(op === 'delete')
  const [busy, wait] = useState(false)
  const [err, report] = useState('')
  const body = useRef<HTMLDivElement>(null)
  const fields = page.fields
  const changed = fields.flatMap((f, i) => (patch.has(i) ? [i] : []))
  const primary = fields.flatMap((f, i) => (f.pk ? [f.name + ' = ' + String(original?.[i])] : [])).join(' · ')
  useEffect(() => {
    if (review) return
    const input =
      body.current?.querySelector<HTMLTextAreaElement>('textarea[data-col="' + focus + '"]:enabled') ||
      body.current?.querySelector<HTMLTextAreaElement>('textarea:enabled')
    input?.focus()
    input?.select()
  }, [review, focus])
  function set(i: number, value: Cell | undefined) {
    const pending = new Map(patch)
    if (
      value === undefined ||
      (!insert && String(value) === String(original?.[i]) && (value === null) === (original?.[i] === null))
    )
      pending.delete(i)
    else pending.set(i, value)
    setPatch(pending)
    report('')
  }
  async function commit() {
    if (busy) return
    const base = { table, revision: page.revision }
    const values = Object.fromEntries(changed.map((i) => [fields[i].name, patch.get(i)!]))
    const change: WriteRow =
      op === 'delete'
        ? { ...base, op, original: original! }
        : op === 'insert'
          ? { ...base, op, fields: values }
          : { ...base, op, original: original!, fields: values }
    wait(true)
    try {
      await window.pier.writeRow(dbTarget(profile), change)
      notify(table + ' · 已' + { insert: '新增', update: '更新', delete: '删除' }[op] + ' 1 条记录')
      saved()
    } catch (e) {
      report(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal wide title={(review && op !== 'delete' ? '确认' : '') + labels[op]} busy={busy} close={close}>
      <fieldset disabled={busy} className="record-editor">
        <div className="row-target">
          <Engine kind={profile.kind} />
          {profile.name}
          <span>/</span>
          <b>{table}</b>
          {original && <code title={primary}>{primary}</code>}
        </div>
        {!review ? (
          <div className="field-list" ref={body}>
            {fields.map((f, i) => {
              const locked = f.generated || (!insert && !!f.pk)
              const nullable = !f.notNull && !f.pk
              const value = patch.has(i) ? patch.get(i) : original?.[i]
              return (
                <div key={f.name} className={'row-field ' + (patch.has(i) ? 'touched' : '')}>
                  <div className="field-name" title={f.name}>
                    <b>
                      {!!f.pk && <KeyRound size={12} />}
                      {f.name}
                    </b>
                    <small>
                      {f.type || '任意类型'}
                      {f.generated ? ' · 生成列' : f.auto ? ' · 自动编号' : ''}
                    </small>
                  </div>
                  {locked ? (
                    <div className="locked-field">
                      <LockKeyhole size={12} />
                      {insert ? '自动生成' : display(value)}
                    </div>
                  ) : (
                    <>
                      <textarea
                        aria-label={f.name}
                        rows={
                          typeof value === 'string' && (value.length > 58 || value.includes('\n')) ? 3 : 1
                        }
                        data-col={i}
                        placeholder={
                          value === null
                            ? 'NULL'
                            : value === undefined
                              ? f.auto || f.defaultValue != null
                                ? '使用默认值'
                                : nullable
                                  ? '可留空'
                                  : '必填'
                              : '空字符串'
                        }
                        value={value ?? ''}
                        onChange={(e) => set(i, e.target.value)}
                      />
                      <div className="cell-controls">
                        {nullable && (
                          <button
                            className={'null-control ' + (value === null ? 'on' : '')}
                            title="设为 NULL"
                            onClick={() => set(i, null)}
                          >
                            NULL
                          </button>
                        )}
                        <button title="设为空字符串" onClick={() => set(i, '')}>
                          ''
                        </button>
                        <button title="撤销此字段" disabled={!patch.has(i)} onClick={() => set(i, undefined)}>
                          <RotateCcw size={13} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <>
            <p>
              {op === 'delete'
                ? '确认删除下方记录？此操作可能触发关联表的级联删除。'
                : insert
                  ? '仅写入已填写的字段，其他字段由数据库赋值。'
                  : '请核对更改，其他字段将保留原值。'}
            </p>
            <div className="record-diff">
              {(op === 'delete' ? fields.map((_, i) => i) : changed).map((i) => (
                <div key={i}>
                  <strong>{fields[i].name}</strong>
                  {original && (
                    <span className={op === 'delete' ? 'deleted' : ''}>{display(original[i])}</span>
                  )}
                  {op === 'update' && <ArrowRight />}
                  {op !== 'delete' && <span className="added">{display(patch.get(i))}</span>}
                </div>
              ))}
            </div>
          </>
        )}
        {err && <div className="error">{err}</div>}
        <footer>
          {!review && <small>{changed.length} 个字段已更改</small>}
          {review && op !== 'delete' && (
            <button
              onClick={() => {
                showReview(false)
                report('')
              }}
            >
              <ArrowLeft />
              返回编辑
            </button>
          )}
          <div className="grow" />
          <button onClick={close}>取消</button>
          {review ? (
            <button className={op === 'delete' ? 'danger' : 'primary'} onClick={commit}>
              {op === 'delete' ? <Trash2 /> : <Check />}
              {busy ? '提交中…' : op === 'delete' ? '确认删除' : '确认写入'}
            </button>
          ) : (
            <button className="primary" disabled={!changed.length} onClick={() => showReview(true)}>
              预览更改
              <ArrowRight />
            </button>
          )}
        </footer>
      </fieldset>
    </Modal>
  )
}
export type { Edit }
