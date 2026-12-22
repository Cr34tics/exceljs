const colCache = require('./col-cache')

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

// Past the edge of the sheet there is an error, as in Excel when a cell is copied. With
// wraps, it goes on at the other end, as Excel does in a validation.
function slideFormula(formula, fromCell, toCell, wraps = false) {
  const from = colCache.decode(fromCell)
  const to = colCache.decode(toCell)
  const slide = (n, max) => {
    if (n >= 1 && n <= max) return n
    return wraps ? ((((n - 1) % max) + max) % max) + 1 : undefined
  }
  return formula.replace(tokenRx, (token, ref) => {
    if (!ref) {
      return token
    }
    const text = ref.toUpperCase()
    const nRows = allRows.test(text) ? 0 : to.row - from.row
    const nColumns = allColumns.test(text) ? 0 : to.col - from.col
    const moved = text.replace(
      /(\$?)(?:([A-Z]+)|(\d+))/g,
      (part, dollar, letters, digits) => {
        if (dollar) {
          return part
        }
        if (letters) {
          const n = slide(colCache.l2n(letters) + nColumns, colCache.MAX_COLUMN)
          return n ? colCache.n2l(n) : '#REF!'
        }
        return slide(Number(digits) + nRows, colCache.MAX_ROW) || '#REF!'
      },
    )
    return moved.includes('#REF!') ? '#REF!' : moved
  })
}

module.exports = {
  slideFormula,
}
