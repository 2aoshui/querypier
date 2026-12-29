/**
 * Pretty-print valid JSON while preserving exact numeric lexemes (64-bit integers,
 * high-precision decimals, scientific notation) without converting numbers through IEEE-754.
 */
export function formatJsonLossless(input: string, indentSize = 2): string {
  // Validate syntax using the standard JSON parser first.
  JSON.parse(input)

  const unit = ' '.repeat(Math.max(0, indentSize))
  let out = ''
  let depth = 0
  let i = 0
  const len = input.length

  const skipSpace = () => {
    while (i < len) {
      const ch = input.charCodeAt(i)
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) i++
      else break
    }
  }

  const readString = () => {
    const start = i
    i++ // opening quote
    while (i < len) {
      const ch = input.charCodeAt(i)
      if (ch === 92) {
        i += 2
      } else if (ch === 34) {
        i++
        break
      } else {
        i++
      }
    }
    return input.slice(start, i)
  }

  const readPrimitive = () => {
    const start = i
    while (i < len) {
      const ch = input.charCodeAt(i)
      if (
        ch === 32 ||
        ch === 9 ||
        ch === 10 ||
        ch === 13 ||
        ch === 44 || // ,
        ch === 58 || // :
        ch === 93 || // ]
        ch === 125 // }
      ) {
        break
      }
      i++
    }
    return input.slice(start, i)
  }

  const formatValue = () => {
    skipSpace()
    if (i >= len) return
    const ch = input[i]
    if (ch === '"') {
      out += readString()
      return
    }
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']'
      i++
      skipSpace()
      if (i < len && input[i] === close) {
        i++
        out += ch + close
        return
      }
      out += ch + '\n'
      depth++
      while (i < len) {
        skipSpace()
        out += unit.repeat(depth)
        if (ch === '{') {
          out += readString()
          skipSpace()
          if (input[i] === ':') i++
          out += ': '
          formatValue()
        } else {
          formatValue()
        }
        skipSpace()
        if (input[i] === ',') {
          i++
          out += ',\n'
        } else {
          if (input[i] === close) i++
          depth--
          out += '\n' + unit.repeat(depth) + close
          return
        }
      }
      return
    }
    out += readPrimitive()
  }

  formatValue()
  return out
}
