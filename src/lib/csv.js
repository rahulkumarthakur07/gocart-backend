import { AppError } from './http.js'

// A spreadsheet runs a cell that starts with one of these. Written with a ' in front, which
// parseCsv() takes off again.
const cell = (value) => {
  const text = String(value ?? '')
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
}
export const toCsv = (rows) => rows.map((row) => row.map(cell).join(',')).join('\r\n')

// Rows of cells. Spreadsheets of some countries separate them with ; and a copied table has tabs.
export function parseCsv(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const first = source.slice(0, source.search(/[\r\n]|$/)).replace(/"[^"]*"/g, '')
  const separator = [',', ';', '\t'].reduce((best, mark) => (first.split(mark).length > first.split(best).length ? mark : best))
  const rows = [[]]
  let value = ''
  let quoted = false
  const end = () => {
    rows.at(-1).push(value.trim().replace(/^'(?=[=+\-@])/, ''))
    value = ''
  }
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]
    if (quoted) {
      if (char !== '"') value += char
      else if (source[at + 1] === '"') {
        value += '"'
        at += 1
      } else quoted = false
    } else if (char === '"' && !value.trim()) {
      value = ''
      quoted = true
    } else if (char === separator) end()
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[at + 1] === '\n') at += 1
      end()
      rows.push([])
    } else value += char
  }
  if (quoted) throw new AppError(400, 'The file is not complete: a quotation mark is never closed')
  end()
  return rows
}
