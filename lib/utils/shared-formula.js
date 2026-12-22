const colCache = require('./col-cache')

// up to XFD and 1048576: anything beyond them is a name
const col = /\$?(?:[A-W]?[A-Z]{1,2}|X[A-E][A-Z]|XF[A-D])/.source
const row =
  /\$?(?:[1-9]\d{0,5}|10[0-3]\d{4}|104[0-7]\d{3}|1048[0-4]\d\d|10485[0-6]\d|104857[0-6])/
    .source
const wholeSheet = /\$?(?:1:\$?1048576|A:\$?XFD)/.source
// of a name or reference: anything but spaces, quotes, brackets and operators
const nameChar = /[^\s!"#%&'()*+,\-/:;<=>@[\]^`{|}~]/.source

const tokenRx = new RegExp(
  [
    // Strings, quoted sheet names and brackets, where ' escapes the next
    // character. A bracket matches up to its "]", but doesn't require one: many
    // "[" would take quadratic time.
    /"[^"]*"|'[^']*'|\[(?:'.|[^'\]])*/.source,
    // The references to move: a cell, whole columns or whole rows. Before "(" it
    // is a function, and before "!" a sheet, as in Jan:Dec!A1.
    `(?!${wholeSheet})(${col}${row}|${col}:${col}|${row}:${row})(?!${nameChar}|[(!])`,
    // any other name
    `${nameChar}+`,
  ].join('|'),
  'gi',
)

function slideFormula(formula, fromCell, toCell) {
  const from = colCache.decode(fromCell)
  const to = colCache.decode(toCell)
  const slide = (part, dollar, letters, digits) => {
    if (dollar) {
      return part
    }
    return letters
      ? colCache.n2l(colCache.l2n(letters) + to.col - from.col)
      : Number(digits) + to.row - from.row
  }
  return formula.replace(tokenRx, (token, ref) =>
    ref ? ref.toUpperCase().replace(/(\$?)(?:([A-Z]+)|(\d+))/g, slide) : token,
  )
}

module.exports = {
  slideFormula,
}
