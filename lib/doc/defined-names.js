'use strict'

const _ = require('../utils/under-dash')
const colCache = require('../utils/col-cache')
const CellMatrix = require('../utils/cell-matrix')
const Range = require('./range')

// with a cell, or whole columns or rows
const rangeRegexp =
  /^[$]\w+[$]\d+(:[$]\w+[$]\d+)?$|^[$][A-Z]+:[$][A-Z]+$|^[$]\d+:[$]\d+$/i

const isRange = (text) =>
  colCache.isReference(text) && rangeRegexp.test(text.split('!').pop())

// a location can also be its text
const decode = (location) =>
  typeof location === 'string' ? colCache.decodeEx(location) : location

const ROWS = ['top', 'bottom']
const COLUMNS = ['left', 'right']

// Join the ranges that have the same rows and are side by side, or the same
// columns and are on top of each other
const join = (ranges, same, [first, last]) => {
  const previous = {}
  return ranges
    .sort((a, b) => a[first] - b[first])
    .filter((range) => {
      const key = [range.sheetName, ...same.map((edge) => range[edge])]
      const before = previous[key]
      if (before && range[first] <= before[last] + 1) {
        before[last] = Math.max(before[last], range[last])
        return false
      }
      previous[key] = range
      return true
    })
}

class DefinedNames {
  constructor() {
    this.matrixMap = Object.create(null)
  }

  getMatrix(name) {
    const matrix =
      this.matrixMap[name] || (this.matrixMap[name] = new CellMatrix())
    return matrix
  }

  // add a name to a cell. locStr in the form SheetName!$col$row or SheetName!$c1$r1:$c2:$r2
  add(locStr, name) {
    this.addEx(locStr, name)
  }

  addEx(locOrStr, name) {
    const location = decode(locOrStr)
    const matrix = this.getMatrix(name)
    const range = location.top && location.left && new Range(location)
    if (range && (range.isBig || range.isWholeRows)) {
      // it stays a range, so take out the cells that have the name already
      matrix.removeCellEx(location)
      matrix.addCellEx(location)
    } else if (location.top) {
      for (let col = location.left; col <= location.right; col++) {
        for (let row = location.top; row <= location.bottom; row++) {
          const address = {
            sheetName: location.sheetName,
            address: colCache.n2l(col) + row,
            row,
            col,
          }

          matrix.addCellEx(address)
        }
      }
    } else {
      matrix.addCellEx(location)
    }
  }

  remove(locStr, name) {
    this.removeEx(locStr, name)
  }

  removeEx(location, name) {
    const matrix = this.getMatrix(name)
    matrix.removeCellEx(decode(location))
  }

  removeAllNames(locOrStr) {
    const location = decode(locOrStr)
    _.each(this.matrixMap, (matrix) => {
      matrix.removeCellEx(location)
    })
  }

  forEach(callback) {
    _.each(this.matrixMap, (matrix, name) => {
      matrix.forEach((cell) => {
        callback(name, cell)
      })
    })
  }

  // get all the names of a cell
  getNames(addressStr) {
    return this.getNamesEx(addressStr)
  }

  getNamesEx(addressOrStr) {
    const address = decode(addressOrStr)
    return _.map(
      this.matrixMap,
      (matrix, name) => matrix.findCellEx(address) && name,
    ).filter(Boolean)
  }

  _explore(matrix, cell) {
    cell.mark = false
    const { sheetName } = cell

    const range = new Range(cell.row, cell.col, cell.row, cell.col, sheetName)
    let x
    let y

    // grow vertical - only one col to worry about
    function vGrow(yy, edge) {
      const c = matrix.findCellAt(sheetName, yy, cell.col)
      if (!c || !c.mark) {
        return false
      }
      range[edge] = yy
      c.mark = false
      return true
    }
    for (y = cell.row - 1; vGrow(y, 'top'); y--);
    for (y = cell.row + 1; vGrow(y, 'bottom'); y++);

    // grow horizontal - ensure all rows can grow
    function hGrow(xx, edge) {
      const cells = []
      for (y = range.top; y <= range.bottom; y++) {
        const c = matrix.findCellAt(sheetName, y, xx)
        if (c && c.mark) {
          cells.push(c)
        } else {
          return false
        }
      }
      range[edge] = xx
      for (let i = 0; i < cells.length; i++) {
        cells[i].mark = false
      }
      return true
    }
    for (x = cell.col - 1; hGrow(x, 'left'); x--);
    for (x = cell.col + 1; hGrow(x, 'right'); x++);

    return range
  }

  getRanges(name, matrix) {
    matrix = matrix || this.matrixMap[name]

    if (!matrix) {
      return { name, ranges: [] }
    }

    // mark and sweep!
    matrix.forEach((cell) => {
      cell.mark = true
    })
    let ranges = matrix
      .map((cell) => cell.mark && this._explore(matrix, cell))
      .filter(Boolean)

    if (matrix.bigRanges.size) {
      // cells next to a big range have been explored without it
      ranges = ranges.concat(
        Array.from(matrix.bigRanges, (range) => new Range(range)),
      )
      ranges = join(join(ranges, ROWS, COLUMNS), COLUMNS, ROWS)
    }

    return {
      name,
      ranges: ranges.map((range) => range.$shortRange),
    }
  }

  normaliseMatrix(matrix, sheetName) {
    // some of the cells might have shifted on specified sheet
    // need to reassign rows, cols
    matrix.forEachInSheet(sheetName, (cell, row, col) => {
      if (cell) {
        if (cell.row !== row || cell.col !== col) {
          cell.row = row
          cell.col = col
          cell.address = colCache.n2l(col) + row
        }
      }
    })
  }

  moveSheet(from, to) {
    _.each(this.matrixMap, (matrix) => {
      matrix.moveSheet(from, to)
    })
  }

  spliceRows(sheetName, start, numDelete, numInsert) {
    _.each(this.matrixMap, (matrix) => {
      matrix.spliceRows(sheetName, start, numDelete, numInsert)
      this.normaliseMatrix(matrix, sheetName)
    })
  }

  spliceColumns(sheetName, start, numDelete, numInsert) {
    _.each(this.matrixMap, (matrix) => {
      matrix.spliceColumns(sheetName, start, numDelete, numInsert)
      this.normaliseMatrix(matrix, sheetName)
    })
  }

  get model() {
    // To get names per cell - just iterate over all names finding cells if they exist
    return _.map(this.matrixMap, (matrix, name) =>
      this.getRanges(name, matrix),
    ).filter((definedName) => definedName.ranges.length)
  }

  set model(value) {
    this._setModel(value)
  }

  _setModel(value, made = { cells: 0 }) {
    // value is [ { name, ranges }, ... ]
    const matrixMap = (this.matrixMap = Object.create(null))
    value.forEach((definedName) => {
      const matrix = (matrixMap[definedName.name] = new CellMatrix())
      // the ranges of a formula are its parts between the commas
      // (each only once, as a small file can repeat one a million times)
      const ranges = [...new Set(definedName.ranges)].filter(
        (text) => !/#REF!$/.test(text),
      )
      if (!ranges.every(isRange)) return
      ranges.forEach((rangeStr) => {
        const area = colCache.decodeEx(rangeStr)
        const { sheetName, row, col, bottom = row } = area
        if (bottom > colCache.MAX_ROW) return
        // (not addCellEx() for a cell, which first looks for it in the big ranges)
        if (row && col) matrix.getCellAt(sheetName, row, col)
        // a range from row 0 has no cells
        else if (area.top && area.left) {
          const range = new Range(area)
          if (
            range.isWholeRows ||
            range.staysRange(made, range.countWithRows)
          ) {
            matrix.bigRanges.add(range)
          } else {
            matrix.addCellEx(area)
          }
        }
      })
    })
  }
}

module.exports = DefinedNames
