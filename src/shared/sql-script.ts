export interface SqlStatement {
  sql: string
  line: number
}

// Split the entire selection before executing anything. Keep the original text
// inside statements, including line endings in quoted strings.
export function splitSqlScript(text: string, dialect: 'mysql' | 'sqlite'): SqlStatement[] {
  const mysql = dialect === 'mysql'
  const statements: SqlStatement[] = []
  let delimiter = ';'
  let start = -1
  let line = 1
  let counted = 0
  let trigger: 'create' | 'body' | 'semicolon' | 'end' | undefined
  const directive = /^[ \t\uFEFF]*DELIMITER\b([^\r\n]*)/imy
  const identifier = /[\w$\u0080-\uFFFF]+/y

  function lineAt(offset: number) {
    for (; counted < offset; counted++) {
      if (text[counted] === '\n' || (text[counted] === '\r' && text[counted + 1] !== '\n')) line++
    }
    return line
  }
  function finish(end: number) {
    if (start >= 0) statements.push({ sql: text.slice(start, end).trimEnd(), line: lineAt(start) })
    start = -1
    trigger = undefined
  }
  for (let i = 0; i < text.length;) {
    const c = text[i]
    if (mysql && (i === 0 || text[i - 1] === '\n' || text[i - 1] === '\r')) {
      directive.lastIndex = i
      const match = directive.exec(text)
      if (match) {
        const next = match[1].trim()
        if (start >= 0) throw Error(`第 ${lineAt(i)} 行 DELIMITER 前的语句缺少结束符 ${delimiter}`)
        if (!/^[;/|$@!%&~^:+=]{1,16}$/.test(next)) {
          throw Error(`第 ${lineAt(i)} 行的 DELIMITER 无效，请使用 $$、// 或 ; 等分隔符`)
        }
        delimiter = next
        i = directive.lastIndex
        continue
      }
    }
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (text.startsWith(delimiter, i)) {
      if (trigger === 'body' || trigger === 'semicolon') trigger = 'semicolon'
      else finish(i)
      i += delimiter.length
      continue
    }
    const dash = text.startsWith('--', i) && (!mysql || i + 2 === text.length || text.charCodeAt(i + 2) <= 32)
    if (dash || (mysql && c === '#')) {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) throw Error(`第 ${lineAt(i)} 行的块注释未闭合`)
      if (mysql && start < 0 && (text[i + 2] === '!' || text[i + 2] === '+')) start = i
      i = end + 2
      continue
    }

    // SQLite's CREATE TRIGGER body ends with "; END". CASE ... END in
    // the middle of an expression must not terminate the trigger.
    if (!mysql && (start < 0 || trigger)) {
      identifier.lastIndex = i
      const word = identifier.exec(text)?.[0].toUpperCase()
      if (start < 0 && word === 'CREATE') trigger = 'create'
      else if (trigger === 'create') {
        if (word === 'TRIGGER') trigger = 'body'
        else if (word !== 'TEMP' && word !== 'TEMPORARY') trigger = undefined
      } else if (trigger) trigger = trigger === 'semicolon' && word === 'END' ? 'end' : 'body'
      if (word) {
        if (start < 0) start = i
        i = identifier.lastIndex
        continue
      }
    }
    if (start < 0) start = i
    if (c === "'" || c === '"' || c === '`' || (!mysql && c === '[')) {
      const close = c === '[' ? ']' : c
      const opening = i++
      while (i < text.length) {
        if (mysql && c !== '`' && text[i] === '\\') i += 2
        else if (text[i] !== close) i++
        else if (c !== '[' && text[i + 1] === close) i += 2
        else break
      }
      if (i >= text.length) throw Error(`第 ${lineAt(opening)} 行的引号 ${c} 未闭合`)
    }
    i++
  }
  if (trigger === 'body' || trigger === 'semicolon') throw Error(`第 ${lineAt(start)} 行的触发器缺少 END`)
  finish(text.length)
  return statements
}
