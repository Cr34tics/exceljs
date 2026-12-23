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
    this._numbers = new Map()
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
    this._numbers.set(range, number)
    const { blocks, ...grid } = this._gridOf(range)
    eachBlock(range, grid, (block) => {
      const ranges = blocks.get(block)
      // (most blocks have one range, and a set for each would take more memory)
      if (!ranges) blocks.set(block, [range])
      else if (ranges.size) ranges.add(range)
      else blocks.set(block, new Set([...ranges, range]))
    })
  }

  add(range) {
    if (this._grids && !this.has(range)) this._place(range, this._nAdded++)
    return super.add(range)
  }

  delete(range) {
    if (!super.delete(range)) return false
    if (!this._grids) return true
    this._numbers.delete(range)
    const { blocks, ...grid } = this._gridOf(range)
    eachBlock(range, grid, (block) => {
      const ranges = blocks.get(block)
      if (ranges.size > 1) ranges.delete(range)
      else blocks.delete(block)
    })
    return true
  }

  clear() {
    super.clear()
    this._grids = undefined
  }

  // the same ranges, in the order in which they win if they overlap
  copy() {
    const numberOf = (range) => (this._grids ? this._numbers.get(range) : 0)
    return new RangeSet([...this].sort((a, b) => numberOf(a) - numberOf(b)))
  }

  // put what is left of a range in its place
  replace(range, parts) {
    this._makeGrids()
    const number = this._numbers.get(range)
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
    let lastNumber = -1
    this._grids.forEach((grid) => {
      const ranges = grid.blocks.get(blockOf(cell.row, cell.col, grid))
      ranges?.forEach((range) => {
        if (!isIn(range, cell)) return
        const number = this._numbers.get(range)
        if (number < lastNumber) return
        last = range
        lastNumber = number
      })
    })
    return last
  }

  // the ranges that have a cell in an area, the one added last first
  touching(area) {
    if (!this.size) return []
    this._makeGrids()
    const found = new Set()
    const collect = (ranges) => {
      ranges?.forEach((range) => {
        if (range.intersects(area)) found.add(range)
      })
    }
    this._grids.forEach((grid) => {
      const { height, width, blocks } = grid
      const nRows = 2 + (area.bottom - area.top) / height
      const nColumns = 2 + (area.right - area.left) / width
      if (nRows * nColumns > blocks.size) blocks.forEach(collect)
      else eachBlock(area, grid, (block) => collect(blocks.get(block)))
    })
    return [...found].sort(
      (a, b) => this._numbers.get(b) - this._numbers.get(a),
    )
  }
}

module.exports = RangeSet
