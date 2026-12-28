import assert from 'node:assert/strict'
import test from 'node:test'
import { parseImport, serializeExport } from '../src/main/files'

test('CSV · BOM、分隔符、换行、引号、空字符串、NULL 和同名文本', () => {
  const source = {
    columns: ['订单', '文本'],
    rows: [
      ['001', '甲,乙'],
      ['002', 'a"b\r\nc'],
      ['003', ''],
      ['004', null],
      ['005', '\\N'],
    ],
  }
  const csv = serializeExport(source, 'csv')
  assert.ok(csv.startsWith('\uFEFF订单,文本\r\n'))
  assert.ok(csv.includes('004,\\N\r\n005,"\\N"'))
  assert.deepEqual(parseImport(csv, 'csv'), source)
  assert.deepEqual(parseImport('name,value\nx,\ny,\\N', 'csv').rows, [
    ['x', ''],
    ['y', null],
  ])
  assert.deepEqual(
    parseImport(serializeExport({ columns: ['a'], rows: [[''], [null]] }, 'csv'), 'csv').rows,
    [[''], [null]],
  )
})

test('CSV · 防护公式型表头及文本，数字负号保留', () => {
  const text = ['=SUM(1,2)', '-2+1', '+2', '@x', '\tvalue', '\r1', '\n1', '  =1', '＝1']
  const csv = serializeExport({ columns: ['=field'], rows: [...text.map((v) => [v]), [-4]] }, 'csv')
  const parsed = parseImport(csv, 'csv')
  assert.deepEqual(parsed.columns, ["'=field"])
  assert.deepEqual(parsed.rows, [...text.map((v) => ["'" + v]), ['-4']])
})

test('CSV · 拒绝缺省、空白、重复表头、列数不符、引号未闭合及超限行', () => {
  for (const text of ['', 'a,b\n', ',b\n1,2', '  ,b\n1,2', 'a,a\n1,2', 'a,b\n1', 'a\n"x']) {
    assert.throws(() => parseImport(text, 'csv'))
  }
  const maximum = 'a\n' + 'x\n'.repeat(10_000)
  assert.equal(parseImport(maximum, 'csv').rows.length, 10_000)
  assert.throws(() => parseImport(maximum + 'x', 'csv'), /10000/)
})

test('JSON · 字段重排、布尔值、长整型、特殊列名、null 和原始公式文本', () => {
  const grid = parseImport(
    '\uFEFF[{"a":true,"__proto__":null,"c":"a\\\":b"},{"c":"=1","a":false,"__proto__":9007199254740993}]',
    'json',
  )
  assert.deepEqual(grid, {
    columns: ['a', '__proto__', 'c'],
    rows: [
      [1, null, 'a":b'],
      [0, '9007199254740993', '=1'],
    ],
  })
  assert.deepEqual(parseImport(serializeExport(grid, 'json'), 'json'), grid)
})

test('JSON · 拒绝无效、重复、嵌套、不一致字段、非有限数字及超限行', () => {
  for (const text of [
    '[]',
    '[{}]',
    '[4]',
    '[null]',
    '[[]]',
    '{}',
    '[{"a":1},{"b":2}]',
    '[{"a":1,"\\u0061":2}]',
    '[{"x":[1]}]',
    '[{"a":{}}]',
    '[{"a":1e400}]',
    'INVALID',
  ]) {
    assert.throws(() => parseImport(text, 'json'))
  }
  assert.throws(() => parseImport(JSON.stringify(Array(10_001).fill({ a: 1 })), 'json'), /10000/)
})

test('导出拒绝重复列、缺失值或无法表示的数字', () => {
  assert.throws(() => serializeExport({ columns: ['x', 'x'], rows: [[1, 2]] }, 'json'), /重复/)
  assert.throws(() => serializeExport({ columns: ['x'], rows: [[]] }, 'csv'), /列数/)
  assert.throws(() => serializeExport({ columns: ['x'], rows: [[Infinity]] }, 'json'))
})
