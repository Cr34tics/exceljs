const colCache = require('./col-cache')

// const cellRefRegex = /(([a-z_\-0-9]*)!)?[$]?([a-z]+)[$]?([1-9][0-9]*)/i;
// first a text or a sheet name in quotes, which stay as they are
const replacementCandidateRx =
  /"[^"]*"|'[^']*'|(([a-z_0-9]*)!)?([a-z0-9_$]{2,})([(])?/gi
const CRrx = /^([$])?([a-z]+)([$])?([1-9][0-9]*)$/i

// Excel goes on at the other end of the sheet
const wrap = (n, max) => ((((n - 1) % max) + max) % max) + 1

function slideFormula(formula, fromCell, toCell) {
  const offset = colCache.decode(fromCell)
  const to = colCache.decode(toCell)
  return formula.replace(
    replacementCandidateRx,
    (refMatch, sheet, sheetMaybe, addrPart, trailingParen) => {
      if (trailingParen) {
        return refMatch
      }
      const match = CRrx.exec(addrPart)
      if (match) {
        const colDollar = match[1]
        const colStr = match[2].toUpperCase()
        const rowDollar = match[3]
        const rowStr = match[4]
        if (colStr.length > 3 || (colStr.length === 3 && colStr > 'XFD')) {
          // > XFD is the highest col number in excel 2007 and beyond, so this is a named range
          return refMatch
        }
        let col = colCache.l2n(colStr)
        let row = parseInt(rowStr, 10)
        if (!colDollar) {
          col = wrap(col + to.col - offset.col, colCache.MAX_COLUMN)
        }
        if (!rowDollar) {
          row = wrap(row + to.row - offset.row, colCache.MAX_ROW)
        }
        const res =
          (sheet || '') +
          (colDollar || '') +
          colCache.n2l(col) +
          (rowDollar || '') +
          row
        return res
      }
      return refMatch
    },
  )
}

module.exports = {
  slideFormula,
}
