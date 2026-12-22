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

// Excel goes on at the other end of the sheet
const wrap = (n, max) => ((((n - 1) % max) + max) % max) + 1

function slideFormula(formula, fromCell, toCell) {
  const from = colCache.decode(fromCell)
  const to = colCache.decode(toCell)
  return formula.replace(tokenRx, (token, ref) => {
    if (!ref) {
      return token
    }
    const text = ref.toUpperCase()
    const nRows = allRows.test(text) ? 0 : to.row - from.row
    const nColumns = allColumns.test(text) ? 0 : to.col - from.col
    return text.replace(
      /(\$?)(?:([A-Z]+)|(\d+))/g,
      (part, dollar, letters, digits) => {
        if (dollar) {
          return part
        }
        return letters
          ? colCache.n2l(
              wrap(colCache.l2n(letters) + nColumns, colCache.MAX_COLUMN),
            )
          : wrap(Number(digits) + nRows, colCache.MAX_ROW)
      },
    )
  })
}

module.exports = {
  slideFormula,
}
