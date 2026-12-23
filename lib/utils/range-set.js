const colCache = require('./col-cache')

// Rows and columns are divided into blocks of a power of two, the smallest that a range
// fits in. So it touches four blocks at most, and a cell is in one for each size.
const blockSize = (length) => 2 ** Math.ceil(Math.log2(Math.max(1, length)))
const blockOf = (row, col, { height, width }) =>
  Math.floor(row / height) * (colCache.MAX_COLUMN + 1) + Math.floor(col / width)

const isInRange = (range, cell) => range.containsEx(cell)

// Ranges that are found by a cell without going through all of them. They have to stay
// as they are while they are in here.
class RangeSet extends Set {
  constructor() {
    super()
    this._grids = new Map()
    this._nAdded = 0
  }

  // the blocks of a range, and the grid with all blocks of that size
  _place({ top, left, bottom, right }) {
    const last = Math.min(bottom, colCache.MAX_ROW)
    const height = blockSize(1 + last - top)
    const width = blockSize(1 + right - left)
    const size = `${height}x${width}`
    if (!this._grids.has(size)) {
      this._grids.set(size, { height, width, blocks: new Map() })
    }
    const grid = this._grids.get(size)
    const blocks = [top, last].flatMap((row) =>
      [left, right].map((col) => blockOf(row, col, grid)),
    )
    return { grid, blocks: new Set(blocks) }
  }

  add(range) {
    if (this.has(range)) return this
    const item = { range, number: this._nAdded++ }
    const { grid, blocks } = this._place(range)
    blocks.forEach((block) => {
      const items = grid.blocks.get(block)
      if (items) items.push(item)
      else grid.blocks.set(block, [item])
    })
    return super.add(range)
  }

  delete(range) {
    if (!this.has(range)) return false
    const { grid, blocks } = this._place(range)
    blocks.forEach((block) => {
      const items = grid.blocks
        .get(block)
        .filter((item) => item.range !== range)
      if (items.length) grid.blocks.set(block, items)
      else grid.blocks.delete(block)
    })
    return super.delete(range)
  }

  // The range that a cell is in, the one added first if there are more.
  // ponytail: goes through all ranges of one size that overlap in one place
  find(cell, isIn = isInRange) {
    let first
    this._grids.forEach((grid) => {
      const items = grid.blocks.get(blockOf(cell.row, cell.col, grid))
      const item = items?.find(({ range }) => isIn(range, cell))
      if (item && !(first?.number < item.number)) first = item
    })
    return first?.range
  }
}

// how often an array has been searched, and its ranges as a set once that is often
const searches = new WeakMap()

// The same for an array, which can grow or be replaced.
RangeSet.findIn = (ranges, cell, isIn = isInRange) => {
  let search = searches.get(ranges)
  if (search?.length !== ranges.length) {
    search = { length: ranges.length, count: 0 }
    searches.set(ranges, search)
  }
  // a set takes about as long as this many searches without one
  if (++search.count <= 100) return ranges.find((range) => isIn(range, cell))
  if (!search.set) {
    search.set = new RangeSet()
    ranges.forEach((range) => search.set.add(range))
  }
  return search.set.find(cell, isIn)
}

module.exports = RangeSet
