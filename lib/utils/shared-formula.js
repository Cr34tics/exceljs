const colCache = require('./col-cache')
const HiddenMap = require('./hidden-map')

// up to XFD and 1048576: anything beyond them is a name
const col = /\$?(?:[A-W]?[A-Z]{1,2}|X[A-E][A-Z]|XF[A-D])/.source
const row =
  /\$?(?:[1-9]\d{0,5}|10[0-3]\d{4}|104[0-7]\d{3}|1048[0-4]\d\d|10485[0-6]\d|104857[0-6])/
    .source
// of a name or reference: anything but spaces, quotes, brackets and operators
const nameChar = /[^\s!"#%&'()*+,\-/:;<=>@[\]^`{|}~]/.source

const tokenRx = new RegExp(
  [
    // Strings, quoted sheet names and brackets, where ' escapes the next
    // character. A bracket matches up to its "]", but doesn't require one: many
    // "[" would take too long.
    /"[^"]*"|'[^']*'|\[(?:'.|[^'\]]+)*/.source,
    // The references to move: cells, whole columns or whole rows. Before "(" it is
    // a function, and before "!" a sheet, as in Jan:Dec!A1.
    `(${col}${row}(?::${col}${row})?|${col}:${col}|${row}:${row})(?!${nameChar}|[(!])`,
    // any other name
    `${nameChar}+`,
  ].join('|'),
  'gi',
)

// all rows or all columns stay so, unless the last one is fixed and the first isn't
const allRows = /^\D*1:(\$?[A-Z]+)?1048576$/
const allColumns = /^\$?A(\$?\d+)?:XFD(\$?\d+)?$/

// the most characters of a formula in Excel
const MAX_LENGTH = 8192

// A formula often moves to many cells, so keep the parts of the last ones: texts, and
// for each reference that moves a list of texts, { row } and { col }
const lastParts = new Map()
let nKept = 0
const partsOf = (formula) => {
  if (lastParts.has(formula)) return lastParts.get(formula)
  const parts = []
  let end = 0
  // (matchAll() is missing in browsers of 2018)
  formula.replace(tokenRx, (token, ref, index) => {
    const text = ref?.toUpperCase()
    if (ref && (text !== ref || /(^|:)\w|[A-Z]\d/.test(text))) {
      const rowsStay = allRows.test(text)
      const columnsStay = allColumns.test(text)
      const list = text.match(/:|\$?[A-Z]+|\$?\d+/g).map((part) => {
        if (!columnsStay && /^[A-Z]/.test(part)) {
          return { col: colCache.l2n(part) }
        }
        return !rowsStay && /^\d/.test(part) ? { row: Number(part) } : part
      })
      parts.push(formula.slice(end, index), list)
      end = index + token.length
    }
    return token
  })
  parts.push(formula.slice(end))
  if (formula.length <= MAX_LENGTH) {
    nKept += formula.length
    // that is about 5 MB
    if (nKept > 100000) {
      lastParts.clear()
      nKept = formula.length
    }
    lastParts.set(formula, parts)
  }
  return parts
}

// Past the edge of the sheet there is an error, as in Excel when a cell is copied. With
// wraps, it goes on at the other end, as Excel does in a validation.
function slideFormula(formula, fromCell, toCell, wraps = false) {
  const from = colCache.decode(fromCell)
  const to = colCache.decode(toCell)
  const slide = (n, max) => {
    if (n >= 1 && n <= max) return n
    return (wraps && ((((n - 1) % max) + max) % max) + 1) || undefined
  }
  const move = (part) => {
    if (part.row) return slide(part.row + to.row - from.row, colCache.MAX_ROW)
    if (!part.col) return part
    const n = slide(part.col + to.col - from.col, colCache.MAX_COLUMN)
    return n && colCache.n2l(n)
  }
  return partsOf(formula)
    .map((part) => {
      if (typeof part === 'string') return part
      let moved = ''
      for (const piece of part) {
        const text = move(piece)
        if (!text) return '#REF!'
        moved += text
      }
      return moved
    })
    .join('')
}

// A small file can have a long formula for very many cells. When they get it as their own,
// its text is only made when it is asked for.
const sources = new HiddenMap()
const later = {
  configurable: true,
  enumerable: true,
  get() {
    // (this can also inherit from the object)
    let obj = this
    while (obj && !sources.has(obj)) obj = Object.getPrototypeOf(obj)
    const { formula, from, to } = sources.get(obj) || {}
    return formula && slideFormula(formula, from, to)
  },
  set(value) {
    const property = { value, writable: true, enumerable: true }
    Object.defineProperty(this, 'formula', { ...property, configurable: true })
    sources.set(this, undefined)
  },
}

// Give an object the formula of one cell as another cell has it
function setFormula(obj, formula, from, to) {
  if (formula.length > 100) {
    sources.set(obj, { formula, from, to })
    Object.defineProperty(obj, 'formula', later)
  } else {
    obj.formula = slideFormula(formula, from, to)
  }
  return obj
}

// where such a text comes from
const sourceOf = (obj) => sources.get(obj)

function copyFormula(obj, other) {
  const source = sourceOf(other)
  if (!source) obj.formula = other.formula
  else setFormula(obj, source.formula, source.from, source.to)
}

// { ...model, ...changes }
function copyModel(model, changes) {
  if (!sourceOf(model)) return { ...model, ...changes }
  const copy = {}
  Object.keys(model).forEach((key) => {
    if (key === 'formula') copyFormula(copy, model)
    else copy[key] = model[key]
  })
  return Object.assign(copy, changes)
}

module.exports = {
  MAX_LENGTH,
  slideFormula,
  setFormula,
  sourceOf,
  copyFormula,
  copyModel,
}
