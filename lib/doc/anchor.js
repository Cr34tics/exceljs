'use strict'

const colCache = require('../utils/col-cache')

// how much of a column or row comes before an offset: nothing if its size is 0
const getPart = (offset, size) => (size ? Math.min(size - 1, offset) / size : 0)

class Anchor {
  constructor(worksheet, address, offset = 0) {
    this.worksheet = worksheet

    if (!address) {
      this.nativeCol = 0
      this.nativeColOff = 0
      this.nativeRow = 0
      this.nativeRowOff = 0
    } else if (typeof address === 'string') {
      const decoded = colCache.decodeAddress(address)
      this.nativeCol = decoded.col + offset
      this.nativeColOff = 0
      this.nativeRow = decoded.row + offset
      this.nativeRowOff = 0
    } else if (address.nativeCol !== undefined) {
      this.nativeCol = address.nativeCol || 0
      this.nativeColOff = address.nativeColOff || 0
      this.nativeRow = address.nativeRow || 0
      this.nativeRowOff = address.nativeRowOff || 0
    } else if (address.col !== undefined) {
      this.col = address.col + offset
      this.row = address.row + offset
    } else {
      this.nativeCol = 0
      this.nativeColOff = 0
      this.nativeRow = 0
      this.nativeRowOff = 0
    }
  }

  static asInstance(model) {
    return model instanceof Anchor || model == null ? model : new Anchor(model)
  }

  get col() {
    return this.nativeCol + getPart(this.nativeColOff, this.colWidth)
  }

  // Placing an image creates its columns and rows, so that addRow() continues
  // below it. Reading a position creates none: a file can have any index
  set col(v) {
    this.nativeCol = Math.floor(v)
    if (this.nativeCol < 16384) this.worksheet?.getColumn(this.nativeCol + 1)
    this.nativeColOff = Math.floor((v - this.nativeCol) * this.colWidth)
  }

  get row() {
    return this.nativeRow + getPart(this.nativeRowOff, this.rowHeight)
  }

  set row(v) {
    this.nativeRow = Math.floor(v)
    if (this.nativeRow < 1048576) this.worksheet?.getRow(this.nativeRow + 1)
    this.nativeRowOff = Math.floor((v - this.nativeRow) * this.rowHeight)
  }

  get colWidth() {
    const column = this.worksheet?.columns?.[this.nativeCol]
    // (9 is the default width of a sheet that has no other)
    return column?.isCustomWidth && column.width !== 9
      ? Math.floor(column.width * 10000)
      : 640000
  }

  get rowHeight() {
    const row = this.worksheet?.findRow(this.nativeRow + 1)
    return Math.floor((row?.height ?? 18) * 10000)
  }

  get model() {
    return {
      nativeCol: this.nativeCol,
      nativeColOff: this.nativeColOff,
      nativeRow: this.nativeRow,
      nativeRowOff: this.nativeRowOff,
    }
  }

  set model(value) {
    this.nativeCol = value.nativeCol
    this.nativeColOff = value.nativeColOff
    this.nativeRow = value.nativeRow
    this.nativeRowOff = value.nativeRowOff
  }
}

module.exports = Anchor
