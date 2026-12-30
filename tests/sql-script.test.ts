import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { splitSqlScript } from '../src/shared/sql-script'

test('MySQL 脚本按语句拆分，保留变量、跨行 SQL 和原始行号', () => {
  const set = 'SET @next_id := (SELECT IFNULL(MAX(`id`), 0) + 1 FROM `items`)'
  const insert =
    "INSERT INTO `items` (id, label)\r\nSELECT @next_id, '安卓; 中文'\r\nWHERE NOT EXISTS (SELECT 1 FROM items)"
  const script = [
    '-- 迁移脚本',
    '--',
    set + ';',
    insert + '; -- 结束',
    '',
    '# 下一组;',
    set + '; ' + insert + ';',
  ].join('\r\n')
  assert.deepEqual(splitSqlScript(script, 'mysql'), [
    { sql: set, line: 3 },
    { sql: insert, line: 4 },
    { sql: set, line: 9 },
    { sql: insert, line: 9 },
  ])
})

test('注释、转义、引号和标识符中的分号不会拆分出额外语句', () => {
  const sql = "SELECT 'a\\';b', \"c;\"\"d\", 'it''s;ok', `name``;` /* ; */ FROM t"
  assert.deepEqual(splitSqlScript('/* ; */ ; ' + sql + '; # ;\n SELECT 3--1;', 'mysql'), [
    { sql, line: 1 },
    { sql: 'SELECT 3--1', line: 2 },
  ])
  assert.deepEqual(splitSqlScript("SELECT 'a\\'; SELECT [x;y] --comment;\nFROM t;", 'sqlite'), [
    { sql: "SELECT 'a\\'", line: 1 },
    { sql: 'SELECT [x;y] --comment;\nFROM t', line: 1 },
  ])
  assert.deepEqual(splitSqlScript('; /* ; */\r\n-- ;\n# ;', 'mysql'), [])
  assert.deepEqual(splitSqlScript('/*!40101 SET @x = 1 */; /*+ hint */ SELECT @x;', 'mysql'), [
    { sql: '/*!40101 SET @x = 1 */', line: 1 },
    { sql: '/*+ hint */ SELECT @x', line: 1 },
  ])
})

test('MySQL DELIMITER 保留例程内的分号，后续可切回默认分隔符', () => {
  for (const sep of ['$$', '//', ';;']) {
    const body = `CREATE PROCEDURE p() BEGIN\nSELECT '${sep}'; -- ${sep}\nSELECT 2; END`
    const script = `  delimiter ${sep}\n${body}${sep}\nDELIMITER ;\nCALL p();`
    assert.deepEqual(splitSqlScript(script, 'mysql'), [
      { sql: body, line: 2 },
      { sql: 'CALL p()', line: 6 },
    ])
  }
})

test('SQLite 临时触发器保留 CASE 和多个内部语句，事务命令仍独立执行', () => {
  const script = `CREATE TABLE t(n INT);
CREATE TEMP /* hello */ TRIGGER tr AFTER INSERT ON t BEGIN
  UPDATE t SET n = CASE WHEN new.n = 2 THEN 3 ELSE 4 END;
  UPDATE t SET n = n * 10; -- finish;
END;
BEGIN; INSERT INTO t VALUES (2); COMMIT;`
  const statements = splitSqlScript(script, 'sqlite')
  assert.deepEqual(
    statements.map((s) => s.line),
    [1, 2, 6, 6, 6],
  )
  const db = new DatabaseSync(':memory:')
  try {
    for (const { sql } of statements) db.prepare(sql).run()
    assert.equal(db.prepare('SELECT n FROM t').get()?.n, 30)
  } finally {
    db.close()
  }
})

test('未闭合的引号、块注释、触发器和错误分隔符在执行前报告位置', () => {
  for (const tail of ["'abc", '/* open', '`a', '"x']) {
    assert.throws(() => splitSqlScript('SELECT 1;\n-- hint\nSELECT ' + tail, 'mysql'), /第 3 行.*未闭合/)
  }
  assert.throws(() => splitSqlScript('CREATE TRIGGER x AFTER INSERT ON t BEGIN SELECT 1;', 'sqlite'), /END/)
  assert.throws(() => splitSqlScript('DELIMITER \nSELECT 1;', 'mysql'), /DELIMITER/)
  assert.throws(() => splitSqlScript('DELIMITER //\nSELECT 1;\nDELIMITER ;', 'mysql'), /第 3 行.*结束符/)
})
