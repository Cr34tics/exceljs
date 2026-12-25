const _ = require('../../../utils/under-dash')

const Range = require('../../../doc/range')
const colCache = require('../../../utils/col-cache')
const RangeSet = require('../../../utils/range-set')
const Enums = require('../../../doc/enums')

const hasValue = ({ type, value }) =>
  type !== Enums.ValueType.Null &&
  type !== Enums.ValueType.Merge &&
  value !== ''

// (what identifies the value of a cell in its model)
const KEYS = ['type', 'value', 'text', 'hyperlink', 'formula', 'result']
// (cells that share a formula have another one each)
const isSameValue = (a, b) =>
  !a.sharedFormula && KEYS.every((key) => _.isEqual(a[key], b?.[key]))

class Merges {
  constructor(rows = []) {
    // the models of the rows, with the cells that are not merged
    this.rows = rows
    // optional mergeCells is array of ranges (like the xml)
    this.merges = Object.create(null)
  }

  add(merge) {
    // merge is {address, master}
    if (this.merges[merge.master]) {
      this.merges[merge.master].expandToAddress(merge.address)
    } else {
      const range = `${merge.master}:${merge.address}`
      this.merges[merge.master] = new Range(range)
      this.merges[merge.master].nCells = 1
    }
    this.merges[merge.master].nCells++
  }

  // the cells of a big merge don't tell how far it goes
  addBig(ranges) {
    _.each(ranges, (range) => {
      const merge = new Range(range)
      // without the sheet name that it can have
      this.merges[merge.tl] = new Range(merge.tl, merge.br)
    })
  }

  // A merge hides every value but that of its first cell. If one that has lost cells goes
  // around other values, only the largest part without them is left. (Not if they are the
  // same as the first one, or programs that repeat it in each row would lose the merge.)
  _cut(merges) {
    const parts = new Map()
    const area = new Range()
    merges.forEach((merge) => {
      const { top, left, bottom, right } = merge
      parts.set(merge, { right, count: 0 })
      area.expand(top, left, bottom, right)
    })
    // the part down to a row, as wide as the values above leave it
    const take = ({ top, left }, part, bottom) => {
      const { right } = part
      const count = (1 + bottom - top) * (1 + right - left)
      if (count > part.count)
        Object.assign(part, { count, best: [bottom, right] })
    }
    const set = new RangeSet(merges)
    const rows = this.rows
      .filter(({ number }) => number >= area.top && number <= area.bottom)
      .sort((a, b) => a.number - b.number)
    rows.forEach(({ number: row, cells }) => {
      cells.filter(hasValue).forEach((cell) => {
        const { address, col } = colCache.decodeAddress(cell.address)
        set.find({ row, col }, (merge, place) => {
          const part = parts.get(merge)
          if (!merge.containsEx(place) || col > part.right) return false
          if (address === merge.tl) part.first = cell
          else if (!isSameValue(cell, part.first)) {
            take(merge, part, row - 1)
            part.right = col - 1
          }
          return false
        })
      })
    })
    parts.forEach((part, merge) => {
      take(merge, part, merge.bottom)
      ;[merge.bottom, merge.right] = part.best
    })
  }

  get mergeCells() {
    // Two that overlap make a file invalid. One that has lost cells can reach over others,
    // so those that have all of their cells come first.
    const merges = Object.values(this.merges)
    const [whole, others] = [[], []]
    merges.forEach((merge) => {
      ;(merge.nCells === merge.count ? whole : others).push(merge)
    })
    if (others.length) this._cut(others)
    const written = new RangeSet()
    ;[...whole, ...others].forEach((merge) => {
      if (merge.count > 1 && !written.touching(merge).length) written.add(merge)
    })
    return merges
      .filter((merge) => written.has(merge))
      .map(({ range }) => range)
  }

  reconcile(mergeCells, rows) {
    // reconcile merge list with merge cells
    _.each(mergeCells, (merge) => {
      const dimensions = colCache.decode(merge)
      for (let i = dimensions.top; i <= dimensions.bottom; i++) {
        const row = rows[i - 1]
        for (let j = dimensions.left; j <= dimensions.right; j++) {
          const cell = row.cells[j - 1]
          if (!cell) {
            // nulls are not included in document - so if master cell has no value - add a null one here
            row.cells[j] = {
              type: Enums.ValueType.Null,
              address: colCache.encodeAddress(i, j),
            }
          } else if (cell.type === Enums.ValueType.Merge) {
            cell.master = dimensions.tl
          }
        }
      }
    })
  }

  getMasterAddress(address) {
    // if address has been merged, return its master's address. Assumes reconcile has been called
    const range = this.hash[address]
    return range && range.tl
  }
}

module.exports = Merges
