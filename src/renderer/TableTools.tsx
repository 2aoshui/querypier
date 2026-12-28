import { useState } from 'react'
import { Plus, X, Check, Filter, ArrowDownUp, Columns3 } from 'lucide-react'
import type { Browse, FilterRule, FilterOp } from '../shared/types'
const operators: Record<FilterOp, string> = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  excludes: '不包含',
  starts: '开头是',
  ends: '结尾是',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  between: '介于',
  null: '是 NULL',
  notnull: '不是 NULL',
}
export type Tool = '筛选' | '排序' | '列'
export const tools = { 筛选: Filter, 排序: ArrowDownUp, 列: Columns3 }
interface Props {
  defaultDesc: boolean
  mode: Tool
  options: Browse
  columns: string[]
  apply: (p: Partial<Browse>) => void
  busy: boolean
  hidden: string[]
  hide: (v: string[]) => void
}
export function TableTools({ defaultDesc, mode, options, columns, apply, busy, hidden, hide }: Props) {
  const create = (): FilterRule => ({ field: columns[0], op: 'eq', value: '' })
  const [rules, set] = useState<FilterRule[]>(options.rules?.length ? options.rules : [create()])
  const [combine, change] = useState(options.combine ?? 'all')
  const [sort, order] = useState(options.sort || columns[0])
  const [desc, direction] = useState(options.desc ?? false)
  const fields = columns.map((c) => <option key={c}>{c}</option>)
  const patch = (i: number, p: Partial<FilterRule>) =>
    set(rules.map((r, k) => (k === i ? { ...r, ...p } : r)))
  if (mode === '列')
    return (
      <div className="query-tools visible-cols">
        <button onClick={() => hide([])}>显示全部</button>
        {columns.map((c) => (
          <label key={c}>
            <input
              type="checkbox"
              checked={!hidden.includes(c)}
              disabled={!hidden.includes(c) && hidden.length >= columns.length - 1}
              onChange={(e) => hide(e.target.checked ? hidden.filter((x) => x !== c) : [...hidden, c])}
            />
            {c}
          </label>
        ))}
      </div>
    )
  if (mode === '排序')
    return (
      <div className="query-tools">
        <div className="rule-actions">
          排序字段
          <select aria-label="排序字段" value={sort} onChange={(e) => order(e.target.value)}>
            {fields}
          </select>
          <select
            aria-label="排序方式"
            value={desc ? 'desc' : 'asc'}
            onChange={(e) => direction(e.target.value === 'desc')}
          >
            <option value="asc">升序</option>
            <option value="desc">降序</option>
          </select>
          <div className="grow" />
          <button disabled={busy} onClick={() => apply({ sort: undefined, desc: defaultDesc })}>
            默认顺序
          </button>
          <button disabled={busy} className="primary" onClick={() => apply({ sort, desc })}>
            <Check />
            应用排序
          </button>
        </div>
      </div>
    )
  return (
    <form
      className="query-tools"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy) apply({ rules, combine })
      }}
    >
      <div className="rule-actions">
        <select
          value={combine}
          aria-label="组合方式"
          onChange={(e) => change(e.target.value as 'all' | 'any')}
        >
          <option value="all">全部满足 · AND</option>
          <option value="any">任一满足 · OR</option>
        </select>
        <button type="button" disabled={rules.length >= 32} onClick={() => set([...rules, create()])}>
          <Plus />
          添加条件
        </button>
        <div className="grow" />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            set([create()])
            change('all')
            apply({ rules: [], combine: 'all' })
          }}
        >
          清空条件
        </button>
        <button className="primary" disabled={busy}>
          <Check />
          应用
        </button>
      </div>
      <div className="rule-list">
        {rules.map((r, i) => (
          <div key={i} className="rule-row">
            <small>{i === 0 ? '条件' : combine === 'all' ? '且' : '或'}</small>
            <select
              value={r.field}
              aria-label={'条件字段 ' + (i + 1)}
              onChange={(e) => patch(i, { field: e.target.value })}
            >
              {fields}
            </select>
            <select
              value={r.op}
              aria-label={'运算符 ' + (i + 1)}
              onChange={(e) => patch(i, { op: e.target.value as FilterOp })}
            >
              {Object.entries(operators).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
            {r.op === 'null' || r.op === 'notnull' ? (
              <div className="grow" />
            ) : (
              <input
                value={r.value}
                maxLength={512}
                placeholder={r.op === 'between' ? '下限' : '输入值'}
                aria-label={'条件值 ' + (i + 1)}
                onChange={(e) => patch(i, { value: e.target.value })}
              />
            )}
            {r.op === 'between' && (
              <>
                <span>至</span>
                <input
                  value={r.end || ''}
                  maxLength={512}
                  placeholder="上限"
                  aria-label={'上限 ' + (i + 1)}
                  onChange={(e) => patch(i, { end: e.target.value })}
                />
              </>
            )}
            <button type="button" title="移除条件" onClick={() => set(rules.filter((_, j) => j !== i))}>
              <X />
            </button>
          </div>
        ))}
      </div>
    </form>
  )
}
