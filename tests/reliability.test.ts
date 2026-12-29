import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatJsonLossless } from '../src/shared/json-format'
import { compareCells, compareExactNumbers, isNumericSqlType } from '../src/shared/sort'
import { resolveDisconnectTabs, saveUnsavedTabs } from '../src/renderer/drafts'
import type { Profile } from '../src/shared/types'
import type { Tab } from '../src/renderer/model'

test('ES JSON 格式化 · 原样保留 64 位大整数和高精度小数词法单元', () => {
  const raw =
    '{"id":9223372036854775807,"neg":-9223372036854775808,"amount":12345678901234567890.0000123450,"exp":1.50e+30,"arr":[1,2.00,{},[]],"text":"brace } \\"9223372036854775807\\""}'
  const formatted = formatJsonLossless(raw, 2)
  assert.ok(formatted.includes('9223372036854775807'))
  assert.ok(formatted.includes('-9223372036854775808'))
  assert.ok(formatted.includes('12345678901234567890.0000123450'))
  assert.ok(formatted.includes('1.50e+30'))
  assert.ok(formatted.includes('{}'))
  assert.ok(formatted.includes('[]'))
  // Non-whitespace lexemes must match verbatim before and after formatting.
  const strip = (s: string) => s.replace(/\s+/g, '')
  assert.equal(strip(formatted), strip(raw))
  assert.throws(() => formatJsonLossless('{"bad": }'))
})

test('结果排序 · 数值列精确排序负数金额与大整数，文本列保持自然排序', () => {
  assert.equal(isNumericSqlType('DECIMAL(12,2)'), true)
  assert.equal(isNumericSqlType('BIGINT UNSIGNED'), true)
  assert.equal(isNumericSqlType('VARCHAR(64)'), false)

  // Negative decimals returned as strings from MySQL must sort mathematically.
  const amounts = ['-1.20', '-100.00', '-12.00', '0.00', '2.50', '10.00', '-0.50']
  const sortedAmounts = [...amounts].sort((a, b) => compareCells(a, b, 'number'))
  assert.deepEqual(sortedAmounts, ['-100.00', '-12.00', '-1.20', '-0.50', '0.00', '2.50', '10.00'])

  // 64-bit integers beyond Number.MAX_SAFE_INTEGER.
  const bigIds = ['9223372036854775807', '9223372036854775805', '9223372036854775806', '-9223372036854775808']
  assert.deepEqual(
    [...bigIds].sort((a, b) => compareCells(a, b, 'number')),
    ['-9223372036854775808', '9223372036854775805', '9223372036854775806', '9223372036854775807'],
  )

  // Scientific notation & exact equality with trailing zeros.
  assert.equal(compareExactNumbers('1.20', '1.2'), 0)
  assert.equal(compareExactNumbers('-0.00', '0'), 0)
  assert.ok((compareExactNumbers('1e2', '99') ?? 0) > 0)

  // Text column preserves natural sorting and does not coerce order codes.
  const codes = ['ORD-10', 'ORD-2', 'ORD-1']
  assert.deepEqual(
    [...codes].sort((a, b) => compareCells(a, b, 'text')),
    ['ORD-1', 'ORD-2', 'ORD-10'],
  )
  // Nulls sort consistently after non-null values.
  assert.deepEqual(
    [null, '-10.00', '5.00'].sort((a, b) => compareCells(a, b, 'number')),
    ['-10.00', '5.00', null],
  )
})

test('草稿保护 · 删除/断开连接可保留离线草稿且不自动执行，保存取消或失败时保留全部状态', async () => {
  const profile: Profile = {
    id: 'conn-1',
    name: 'Demo',
    kind: 'sqlite',
    host: '',
    port: 0,
    user: '',
    database: ':memory:',
    tls: false,
  }
  const tabs: Tab[] = [
    { id: 't1', profile, name: '未保存 SQL', code: 'SELECT 1', auto: true, dirty: true },
    { id: 't2', profile, name: '干净标签', code: 'SELECT 2', auto: true, dirty: false },
  ]

  // Keep offline drafts: dirty tab becomes detached with auto: false, clean tab is closed.
  const kept = resolveDisconnectTabs(tabs, 'conn-1', { keepDrafts: true })
  assert.equal(kept.length, 1)
  assert.equal(kept[0].id, 't1')
  assert.equal(kept[0].detached, true)
  assert.equal(kept[0].auto, false)

  // Discard drafts: both tabs are closed.
  const discarded = resolveDisconnectTabs(tabs, 'conn-1', { keepDrafts: false })
  assert.equal(discarded.length, 0)

  // Save cancelled returns ok: false so caller keeps connection & all drafts intact.
  const cancelled = await saveUnsavedTabs([tabs[0]], new Map([['t1', async () => false]]))
  assert.equal(cancelled.ok, false)

  // Save failure returns ok: false with error reason.
  const failed = await saveUnsavedTabs(
    [tabs[0]],
    new Map([
      [
        't1',
        async () => {
          throw new Error('disk full')
        },
      ],
    ]),
  )
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.ok(failed.reason.includes('disk full'))

  // Save success returns ok: true.
  const ok = await saveUnsavedTabs([tabs[0]], new Map([['t1', async () => true]]))
  assert.equal(ok.ok, true)
})
