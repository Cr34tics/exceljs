const colCache = require('../utils/col-cache')

// The most cells of a range that get an object each. A larger range stays a
// range, because a file of a few KB can have one of 17 billion cells.
const MAX_CELLS = 100000

// The same for all ranges of a workbook together, because a file of a few KB can
// have hundreds of smaller ones. Each range that doesn't fit in stays a range.
const MAX_TOTAL_CELLS = 1000000

// What a splice leaves of the rows or columns first to last, in the new places:
// a part before the inserted ones and a part after them
const splice = (first, last, max, start, numDelete, numInsert) => {
  const shift = numInsert - numDelete
  const parts = [
    [first, Math.min(last, start - 1)],
    [Math.max(first, start + numDelete) + shift, Math.min(last + shift, max)],
  ].filter(([from, to]) => from <= to)
  return parts.length > 1 && !numInsert ? [[first, last + shift]] : parts
}

// used by worksheet to calculate sheet dimensions
class Range {
  constructor() {
    this.decode(arguments)
  }

  // Nothing for a text that is no range on a sheet: a file can have A1:XFE1, for example
  static from(text) {
    try {
      return text ? new Range(text) : undefined
    } catch {
      return undefined
    }
  }

  setTLBR(t, l, b, r, s) {
    if (arguments.length < 4) {
      // setTLBR(tl, br, s)
      const tl = colCache.decodeAddress(t)
      const br = colCache.decodeAddress(l)
      this.setTLBR(tl.row, tl.col, br.row, br.col, b)
    } else {
      // setTLBR(t, l, b, r, s)
      this.model = {
        top: Math.min(t, b),
        left: Math.min(l, r),
        bottom: Math.max(t, b),
        right: Math.max(l, r),
        sheetName: s,
      }
    }
  }

  decode(argv) {
    switch (argv.length) {
      case 5: // [t,l,b,r,s]
        this.setTLBR(argv[0], argv[1], argv[2], argv[3], argv[4])
        break
      case 4: // [t,l,b,r]
        this.setTLBR(argv[0], argv[1], argv[2], argv[3])
        break

      case 3: // [tl,br,s]
        this.setTLBR(argv[0], argv[1], argv[2])
        break
      case 2: // [tl,br]
        this.setTLBR(argv[0], argv[1])
        break

      case 1: {
        const value = argv[0]
        if (value instanceof Range) {
          // copy constructor
          this.model = {
            top: value.model.top,
            left: value.model.left,
            bottom: value.model.bottom,
            right: value.model.right,
            sheetName: value.sheetName,
          }
        } else if (Array.isArray(value)) {
          // an arguments array
          this.decode(value)
        } else if (value.top && value.left && value.bottom && value.right) {
          // a model
          this.model = {
            top: value.top,
            left: value.left,
            bottom: value.bottom,
            right: value.right,
            sheetName: value.sheetName,
          }
        } else {
          // [sheetName!]tl:br
          const tlbr = colCache.decodeEx(value)
          if (tlbr.top) {
            this.model = {
              top: tlbr.top,
              left: tlbr.left,
              bottom: tlbr.bottom,
              right: tlbr.right,
              sheetName: tlbr.sheetName,
            }
          } else {
            this.model = {
              top: tlbr.row,
              left: tlbr.col,
              bottom: tlbr.row,
              right: tlbr.col,
              sheetName: tlbr.sheetName,
            }
          }
        }
        break
      }

      case 0:
        this.model = {
          top: 0,
          left: 0,
          bottom: 0,
          right: 0,
        }
        break

      default:
        throw new Error(
          `Invalid number of arguments to _getDimensions() - ${argv.length}`,
        )
    }
  }

  get top() {
    return this.model.top || 1
  }

  set top(value) {
    this.model.top = value
  }

  get left() {
    return this.model.left || 1
  }

  set left(value) {
    this.model.left = value
  }

  get bottom() {
    return this.model.bottom || 1
  }

  set bottom(value) {
    this.model.bottom = value
  }

  get right() {
    return this.model.right || 1
  }

  set right(value) {
    this.model.right = value
  }

  get sheetName() {
    return this.model.sheetName
  }

  set sheetName(value) {
    this.model.sheetName = value
  }

  get _serialisedSheetName() {
    const { sheetName } = this.model
    if (sheetName) {
      // Without quotes, LibreOffice ignores a reference to a sheet such as 2024,
      // and Excel removes one to a sheet such as Q1, R1C1 or TRUE
      if (
        /^[a-z][a-z0-9]*$/i.test(sheetName) &&
        !/^([a-z]{1,3}\d+|(r|c|rc)(\d.*)?|true|false)$/i.test(sheetName)
      ) {
        return `${sheetName}!`
      }
      return `'${`${sheetName}`.replace(/'/g, "''")}'!`
    }
    return ''
  }

  expand(top, left, bottom, right) {
    if (!this.model.top || top < this.top) this.top = top
    if (!this.model.left || left < this.left) this.left = left
    if (!this.model.bottom || bottom > this.bottom) this.bottom = bottom
    if (!this.model.right || right > this.right) this.right = right
  }

  expandRow(row) {
    if (row) {
      const { dimensions, number } = row
      if (dimensions) {
        this.expand(number, dimensions.min, number, dimensions.max)
      }
    }
  }

  expandToAddress(addressStr) {
    const address = colCache.decodeEx(addressStr)
    this.expand(address.row, address.col, address.row, address.col)
  }

  get tl() {
    return colCache.n2l(this.left) + this.top
  }

  get $t$l() {
    return `$${colCache.n2l(this.left)}$${this.top}`
  }

  get br() {
    return colCache.n2l(this.right) + this.bottom
  }

  get $b$r() {
    return `$${colCache.n2l(this.right)}$${this.bottom}`
  }

  get range() {
    return `${this._serialisedSheetName + this.tl}:${this.br}`
  }

  get $range() {
    return `${this._serialisedSheetName + this.$t$l}:${this.$b$r}`
  }

  get shortRange() {
    return this.count > 1 ? this.range : this._serialisedSheetName + this.tl
  }

  get $shortRange() {
    return this.count > 1 ? this.$range : this._serialisedSheetName + this.$t$l
  }

  get count() {
    return (1 + this.bottom - this.top) * (1 + this.right - this.left)
  }

  get isBig() {
    return this.count > MAX_CELLS
  }

  // what is left of a big range can be this small. Then it gets cells, as in a small
  // file: other functions, such as forEach() of a name, leave out ranges.
  get isSmall() {
    return this.count <= 100
  }

  get isWholeRows() {
    return this.left === 1 && this.right === colCache.MAX_COLUMN
  }

  // For merges and names, which need rows for their cells: a row takes about as much
  // memory as three cells, and 32 places in it up to the right edge as much as one.
  get countWithRows() {
    return this.count + (1 + this.bottom - this.top) * (3 + this.right / 32)
  }

  // If the range gets no cells. made.cells is what those before it in the file got.
  staysRange(made = { cells: 0 }, count = this.count) {
    const cells = made.cells + count
    if (this.isBig || cells > MAX_TOTAL_CELLS) return true
    made.cells = cells
    return false
  }

  toString() {
    return this.range
  }

  intersects(other) {
    if (other.sheetName && this.sheetName && other.sheetName !== this.sheetName)
      return false
    if (other.bottom < this.top) return false
    if (other.top > this.bottom) return false
    if (other.right < this.left) return false
    if (other.left > this.right) return false
    return true
  }

  contains(addressStr) {
    const address = colCache.decodeEx(addressStr)
    return this.containsEx(address)
  }

  containsEx(address) {
    if (
      address.sheetName &&
      this.sheetName &&
      address.sheetName !== this.sheetName
    )
      return false
    return (
      address.row >= this.top &&
      address.row <= this.bottom &&
      address.col >= this.left &&
      address.col <= this.right
    )
  }

  // the up to four ranges that are left without a cell or another range
  without(hole) {
    const { top, left, bottom, right, sheetName } = this
    const { row, col } = hole
    const {
      top: t = row,
      left: l = col,
      bottom: b = row,
      right: r = col,
    } = hole
    if (
      sheetName !== hole.sheetName ||
      !(t <= bottom && b >= top && l <= right && r >= left)
    ) {
      return [this]
    }
    const first = Math.max(top, t)
    const last = Math.min(bottom, b)
    return [
      [top, left, first - 1, right],
      [first, left, last, l - 1],
      [first, r + 1, last, right],
      [last + 1, left, bottom, right],
    ]
      .filter((tlbr) => tlbr[0] <= tlbr[2] && tlbr[1] <= tlbr[3])
      .map((tlbr) => new Range(...tlbr, sheetName))
  }

  spliceRows(...args) {
    const { top, left, bottom, right, sheetName } = this
    return splice(top, bottom, colCache.MAX_ROW, ...args).map(
      ([t, b]) => new Range(t, left, b, right, sheetName),
    )
  }

  spliceColumns(...args) {
    const { top, left, bottom, right, sheetName } = this
    return splice(left, right, colCache.MAX_COLUMN, ...args).map(
      ([l, r]) => new Range(top, l, bottom, r, sheetName),
    )
  }

  get addresses() {
    const addresses = []
    this.forEachAddress((address) => addresses.push(address))
    return addresses
  }

  forEachAddress(cb) {
    const { top, left, bottom, right } = this
    const height = 1 + bottom - top
    for (let col = left; col <= right; col++) {
      // row++ does not change a row above 2 ** 53, so that would never end
      for (let i = 0; i < height; i++) {
        cb(colCache.encodeAddress(top + i, col), top + i, col)
      }
    }
  }
}

module.exports = Range
