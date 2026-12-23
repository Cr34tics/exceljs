const colCache = require('./col-cache')

// Rows and columns are divided into blocks of a power of two, the smallest that a range
// fits in. So it touches four blocks at most, and a cell is in one for each size.
const blockSize = (length) => 2 ** Math.ceil(Math.log2(Math.max(1, length)))
const blockOf = (row, col, { height, width }) =>
  Math.floor(row / height) * (colCache.MAX_COLUMN + 1) + Math.floor(col / width)

const lastRow = ({ bottom }) => Math.min(bottom, colCache.MAX_ROW)

const eachBlock = (area, grid, callback) => {
  const { height, width } = grid
  const last = Math.floor(lastRow(area) / height)
  const right = Math.floor(area.right / width)
  for (let row = Math.floor(area.top / height); row <= last; row++) {
    for (let col = Math.floor(area.left / width); col <= right; col++) {
      callback(blockOf(row * height, col * width, grid))
    }
  }
}

const isInRange = (range, cell) => range.containsEx(cell)

// Ranges that are found by their place, without going through all of them. They have to
// stay where they are while they are in here.
class RangeSet extends Set {
  constructor(ranges = []) {
    super()
    this._nAdded = 0
    this._nSearches = 0
    // by the size of their blocks, but only once they are needed, because it takes
    // about as long to make them as for some searches without them
    this._grids = undefined
    ranges.forEach((range) => this.add(range))
  }

  _makeGrids() {
    if (this._grids) return
    this._grids = new Map()
    this.forEach((range) => this._place(range, this._nAdded++))
  }

  _gridOf(range) {
    const height = blockSize(1 + lastRow(range) - range.top)
    const width = blockSize(1 + range.right - range.left)
    const size = height * 2 * colCache.MAX_COLUMN + width
    if (!this._grids.has(size)) {
      this._grids.set(size, { height, width, blocks: new Map() })
    }
    return this._grids.get(size)
  }

  _place(range, number) {
    const item = { range, number }
    const grid = this._gridOf(range)
    eachBlock(range, grid, (block) => {
      const items = grid.blocks.get(block)
      if (items) items.push(item)
      else grid.blocks.set(block, [item])
    })
  }

  add(range) {
    if (this._grids && !this.has(range)) this._place(range, this._nAdded++)
    return super.add(range)
  }

  delete(range) {
    if (!super.delete(range)) return false
    if (!this._grids) return true
    const grid = this._gridOf(range)
    eachBlock(range, grid, (block) => {
      const items = grid.blocks.get(block)
      if (items.length > 1) {
        items.splice(
          items.findIndex((item) => item.range === range),
          1,
        )
      } else {
        grid.blocks.delete(block)
      }
    })
    return true
  }

  clear() {
    super.clear()
    this._grids = undefined
  }

  // put what is left of a range in its place
  replace(range, parts) {
    this._makeGrids()
    const grid = this._gridOf(range)
    const items = grid.blocks.get(blockOf(range.top, range.left, grid))
    const { number } = items.find((item) => item.range === range)
    this.delete(range)
    parts.forEach((part) => {
      this._place(part, number)
      super.add(part)
    })
  }

  // The range that a cell is in, the one added last if there are more.
  // ponytail: goes through all ranges of one size that overlap in one place
  find(cell, isIn = isInRange) {
    // (most names have no ranges in here, and there can be many names)
    if (!this.size) return undefined
    let last
    if (!this._grids && ++this._nSearches <= 20) {
      this.forEach((range) => {
        if (isIn(range, cell)) last = range
      })
      return last
    }

    this._makeGrids()
    this._grids.forEach((grid) => {
      const items = grid.blocks.get(blockOf(cell.row, cell.col, grid))
      items?.forEach((item) => {
        if (!(item.number < last?.number) && isIn(item.range, cell)) last = item
      })
    })
    return last?.range
  }

  // the ranges that have a cell in an area, the one added last first
  touching(area) {
    if (!this.size) return []
    this._makeGrids()
    const found = new Set()
    const collect = (items) => {
      items?.forEach((item) => {
        if (item.range.intersects(area)) found.add(item)
      })
    }
    this._grids.forEach((grid) => {
      const { height, width, blocks } = grid
      const nRows = 2 + (area.bottom - area.top) / height
      const nColumns = 2 + (area.right - area.left) / width
      if (nRows * nColumns > blocks.size) blocks.forEach(collect)
      else eachBlock(area, grid, (block) => collect(blocks.get(block)))
    })
    return [...found]
      .sort((a, b) => b.number - a.number)
      .map(({ range }) => range)
  }
}

module.exports = RangeSet
