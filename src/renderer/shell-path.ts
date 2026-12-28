import type { Terminal } from '@xterm/xterm'

// Only consume the remote shell's output. Never send a probe to a running
// process, or infer success by evaluating the line the user typed.
function valid(path: string) {
  return path.length <= 4096 &&
    /^(?:\/|~(?:\/|$))/.test(path) &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    !path.split('/').includes('..')
    ? path
    : undefined
}
export function reportedPath(code: number, text: string) {
  if (code === 7) {
    const m = /^file:\/\/[^/]*(\/.*)$/.exec(text)
    if (!m) return
    try {
      return valid(decodeURIComponent(m[1]))
    } catch {
      return
    }
  }
  if (code === 1337 && text.startsWith('CurrentDir=')) return valid(text.slice('CurrentDir='.length))
  if (code === 633 && text.startsWith('P;Cwd='))
    return valid(text.slice(6).replace(/\\x([0-9a-f]{2})/gi, (_, n) => String.fromCharCode(parseInt(n, 16))))
}
export function promptPath(input: string) {
  const line = input.trimEnd()
  const m =
    /^(?:\([^)]+\)\s*)?(?:\[)?[\w.-]+@[\w.-]+(?::|\s+)((?:\/|~).*?)(?:\])?\s*[#$%❯]$/u.exec(line) ??
    /^(?:\S+\s+)?((?:\/|~).*?)\s+[%❯]$/u.exec(line)
  return (m && valid(m[1])) || undefined
}

export function followShell(term: Terminal, update: (path: string) => void) {
  let timer = 0
  let reported = false
  const events = [7, 1337, 633].map((code) =>
    term.parser.registerOscHandler(code, (data) => {
      const path = reportedPath(code, data)
      if (path && term.buffer.active.type === 'normal') {
        reported = true
        window.clearTimeout(timer)
        update(path)
      }
      return false
    }),
  )
  events.push(
    term.onWriteParsed(() => {
      if (reported || term.buffer.active.type !== 'normal') return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const buffer = term.buffer.active
        if (buffer.type !== 'normal') return
        let y = buffer.baseY + buffer.cursorY
        let row = buffer.getLine(y)
        let line = row?.translateToString(true) ?? ''
        while (y > 0 && row?.isWrapped && line.length < 4300) {
          row = buffer.getLine(--y)
          line = (row?.translateToString(false) ?? '') + line
        }
        const path = promptPath(line)
        if (path) update(path)
      }, 85)
    }),
  )
  return () => {
    window.clearTimeout(timer)
    events.forEach((ev) => ev.dispose())
  }
}
