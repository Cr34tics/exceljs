'use strict'

const _ = require('../utils/under-dash')

const Enums = require('./enums')
const colCache = require('../utils/col-cache')
const utils = require('../utils/utils')
const Cell = require('./cell')

class Row {
  constructor(worksheet, number) {
    this._worksheet = worksheet
    this._number = number
    this._cells = []
    this.style = {}
    this.outlineLevel = 0
  }

  // return the row number
  get number() {
    return this._number
  }

  get worksheet() {
    return this._worksheet
  }

  // Inform Streaming Writer that this row (and all rows before it) are complete
  // and ready to write. Has no effect on Worksheet document
  commit() {
    this._worksheet._commitRow(this)
  }

  // helps GC by breaking cyclic references
  destroy() {
    delete this._worksheet
    delete this._cells
    delete this.style
  }

  findCell(colNumber) {
    return this._cells[colNumber - 1]
  }

  // given {address, row, col}, find or create new cell
  getCellEx(address) {
    let cell = this._cells[address.col - 1]
    if (!cell) {
      const column = this._worksheet.getColumn(address.col)
      cell = new Cell(this, column, address.address)
      this._cells[address.col - 1] = cell
      // (the worksheets of the streaming reader and writer have none)
      if (this._worksheet._bigMerges?.size) {
        this._worksheet._joinBigMerge(cell)
      }
    }
    return cell
  }

  // get cell by key, letter or column number
  getCell(col) {
    if (typeof col === 'string') {
      // is it a key?
      const column = this._worksheet.getColumnKey(col)
      if (column) {
        col = column.number
      } else {
        col = colCache.l2n(col)
      }
    }
    return (
      this._cells[col - 1] ||
      this.getCellEx({
        address: colCache.encodeAddress(this._number, col),
        row: this._number,
        col,
      })
    )
  }

  // remove cell(s) and shift all higher cells down by count
  splice(start, count, ...inserts) {
    start = Number(start)
    const nExpand = inserts.length - count
    const first = start + inserts.length
    const move = (col) => {
      const cSrc = this._cells[col - nExpand - 1]
      const cDst = cSrc ? this.getCell(col) : this._cells[col - 1]
      if (cSrc) {
        cDst.value = cSrc.value
        cDst.style = cSrc.style

        cDst._comment = cSrc._comment
      } else if (!cDst) {
        // nothing is or comes here
      } else if (nExpand < 0) {
        cDst.value = null
        cDst.style = {}

        cDst._comment = undefined
      } else {
        // its merge would count it for ever
        cDst.unmerge(true)
        this._cells[col - 1] = undefined
      }
    }
    // from the side that the cells move to
    const nEnd = this._cells.length
    if (nEnd + nExpand > 1000) {
      this._columnsFrom(first, nExpand).forEach(move)
    } else if (nExpand < 0) {
      for (let col = first; col <= nEnd; col++) move(col)
    } else if (nExpand > 0) {
      for (let col = nEnd + nExpand; col >= first; col--) move(col)
    }
    // Those at the end have no other cell to replace them. (None has moved if start or
    // count is no whole number.)
    const isWhole = Number.isInteger(first) && Math.trunc(nExpand) === nExpand
    if (nExpand < 0 && isWhole) {
      const nLeft = Math.min(nEnd, Math.max(first - 1, nEnd + nExpand))
      _.eachItem(this._cells, (cell) => cell.unmerge(true), nLeft)
      _.eachItem(this._cells, (cell) => this._unmergeBelow(cell), nLeft)
      let last = 0
      _.eachItem(this._cells, (cell, index) => {
        // (the first cell of a big merge stays)
        if (index < nLeft || cell.isMerged) last = index + 1
      })
      // (without a gap before them)
      this._cells.length = last
    }

    // now add the new values
    for (let i = 0; i < inserts.length; i++) {
      const cDst = this.getCell(start + i)
      cDst.value = inserts[i]
      cDst.style = {}

      cDst._comment = undefined
    }
  }

  // A value for a cell that is merged with one that is gone would be lost
  _unmergeBelow(master) {
    let row = this
    while (row && master.isMerged && !this._worksheet._bigMerges?.size) {
      row = this._worksheet.findRow(row.number + 1)
      _.eachItem(
        row?._cells || [],
        (cell) => !cell.isMergedTo(master) || cell.unmerge(true),
        master.col - 1,
      )
    }
  }

  // Only where a cell is or comes, because a row can have thousands of empty places
  _columnsFrom(first, nExpand) {
    const columns = new Set()
    _.eachItem(this._cells, (cell, index) => {
      columns.add(index + 1).add(index + 1 + nExpand)
    })
    return [...columns]
      .filter((col) => nExpand && col >= first)
      .sort((a, b) => (nExpand < 0 ? a - b : b - a))
  }

  // Iterate over all non-null cells in this row
  eachCell(options, iteratee) {
    if (!iteratee) {
      iteratee = options
      options = null
    }
    if (options && options.includeEmpty) {
      const n = this._cells.length
      for (let i = 1; i <= n; i++) {
        iteratee(this.getCell(i), i)
      }
    } else {
      _.eachItem(this._cells, (cell, index) => {
        if (cell.type !== Enums.ValueType.Null) {
          iteratee(cell, index + 1)
        }
      })
    }
  }

  // ===========================================================================
  // Page Breaks
  addPageBreak(lft, rght) {
    const ws = this._worksheet
    // lft/rght are 1-based column numbers; convert to 0-based min/max.
    // Use explicit null/undefined checks so that a rght of 1 (max 0)
    // is not mistaken for "unset" and replaced with the full-width default.
    const left = lft === undefined || lft === null ? 0 : Math.max(0, lft - 1)
    // Excel supports columns 1..16384, so the 0-based full-width max is 16383
    const right =
      rght === undefined || rght === null ? 16383 : Math.max(0, rght - 1)
    const pb = {
      id: this._number,
      max: right,
      man: 1,
    }
    if (left) pb.min = left

    ws.rowBreaks.push(pb)
  }

  // return a sparse array of cell values
  get values() {
    const values = []
    _.eachItem(this._cells, (cell) => {
      if (cell.type !== Enums.ValueType.Null) {
        values[cell.col] = cell.value
      }
    })
    return values
  }

  // set the values by contiguous or sparse array, or by key'd object literal
  set values(value) {
    // this operation is not additive - any prior cells are removed
    this._clearCells()
    if (!value) {
      // empty row
    } else if (Array.isArray(value)) {
      let offset = 0
      if (value.hasOwnProperty('0')) {
        // contiguous array - start at column 1
        offset = 1
      }
      // (not forEach(), which takes a step for each empty place)
      _.eachItem(value, (item, index) => {
        this._replaceCell(index + offset, item)
      })
    } else {
      // assume object with column keys
      this._worksheet.eachColumnKey((column, key) => {
        const cellValue = value[key]
        // (a function is no value: a key such as toString finds one in any object)
        if (cellValue !== undefined && typeof cellValue !== 'function') {
          this._replaceCell(column.number, cellValue)
        }
      })
    }
  }

  _clearCells() {
    const cells = this._cells
    this._cells = []
    _.eachItem(cells, (cell) => {
      cell.unmerge()
    })
    _.eachItem(cells, (cell) => {
      // cells of other rows have this one as their master, so it stays, but empty
      if (cell.isMerged) {
        cell.value = null
        cell.style = cell._mergeStyle(this.style, cell._column.style, {})
        cell._comment = undefined
        this._cells[cell.col - 1] = cell
      }
    })
  }

  _replaceCell(col, value) {
    const cell = this.getCell(col)
    // or it would set the value of the big merge that it is in
    cell.unmerge()
    cell.value = value
  }

  // returns true if the row includes at least one cell with a value
  get hasValues() {
    return _.eachItem(this._cells, (cell) => cell.type !== Enums.ValueType.Null)
  }

  get cellCount() {
    return this._cells.length
  }

  get actualCellCount() {
    let count = 0
    this.eachCell(() => {
      count++
    })
    return count
  }

  // get the min and max column number for the non-null cells in this row or null
  get dimensions() {
    let min = 0
    let max = 0
    _.eachItem(this._cells, (cell) => {
      if (cell.type !== Enums.ValueType.Null) {
        if (!min || min > cell.col) {
          min = cell.col
        }
        if (max < cell.col) {
          max = cell.col
        }
      }
    })
    return min > 0
      ? {
          min,
          max,
        }
      : null
  }

  // =========================================================================
  // styles
  _applyStyle(name, value) {
    this.style[name] = value
    _.eachItem(this._cells, (cell) => {
      cell[name] = value
    })
    return value
  }

  get numFmt() {
    return this.style.numFmt
  }

  set numFmt(value) {
    this._applyStyle('numFmt', value)
  }

  get font() {
    return this.style.font
  }

  set font(value) {
    this._applyStyle('font', value)
  }

  get alignment() {
    return this.style.alignment
  }

  set alignment(value) {
    this._applyStyle('alignment', value)
  }

  get protection() {
    return this.style.protection
  }

  set protection(value) {
    this._applyStyle('protection', value)
  }

  get border() {
    return this.style.border
  }

  set border(value) {
    this._applyStyle('border', value)
  }

  get fill() {
    return this.style.fill
  }

  set fill(value) {
    this._applyStyle('fill', value)
  }

  get hidden() {
    return !!this._hidden
  }

  set hidden(value) {
    this._hidden = value
  }

  get outlineLevel() {
    return this._outlineLevel || 0
  }

  set outlineLevel(value) {
    this._outlineLevel = value
  }

  get collapsed() {
    return !!(
      this._outlineLevel &&
      this._outlineLevel >= this._worksheet.properties.outlineLevelRow
    )
  }

  // =========================================================================
  get model() {
    const cells = []
    let min = 0
    let max = 0
    _.eachItem(this._cells, (cell) => {
      const cellModel = cell.model
      if (cellModel) {
        if (!min || min > cell.col) {
          min = cell.col
        }
        if (max < cell.col) {
          max = cell.col
        }
        cells.push(cellModel)
      }
    })

    // a row in a big merge can have no cells
    return cells.length ||
      utils.isSize(this.height) ||
      this.hidden ||
      this.outlineLevel ||
      Object.keys(this.style || {}).length
      ? {
          cells,
          number: this.number,
          min,
          max,
          height: this.height,
          style: this.style,
          hidden: this.hidden,
          outlineLevel: this.outlineLevel,
          collapsed: this.collapsed,
        }
      : null
  }

  set model(value) {
    if (value.number !== this._number) {
      throw new Error('Invalid row number in model')
    }
    this._clearCells()
    let previousAddress
    value.cells.forEach((cellModel) => {
      switch (cellModel.type) {
        case Cell.Types.Merge:
          // special case - don't add this types (the merge comes later, and
          // one without a master is an empty cell in a file)
          if (cellModel.master) {
            const { address, style, comment } = cellModel
            this.getCellEx(colCache.decodeAddress(address)).model = {
              type: Cell.Types.Null,
              address,
              style,
              comment,
            }
          }
          break
        default: {
          let address
          if (cellModel.address) {
            address = colCache.decodeAddress(cellModel.address)
          } else if (previousAddress) {
            // This is a <c> element without an r attribute
            // Assume that it's the cell for the next column
            const { row } = previousAddress
            const col = previousAddress.col + 1
            address = {
              row,
              col,
              address: colCache.encodeAddress(row, col),
              $col$row: `$${colCache.n2l(col)}$${row}`,
            }
          }
          previousAddress = address
          const cell = this.getCellEx(address)
          cell.model = cellModel
          break
        }
      }
    })

    if (utils.isSize(value.height)) {
      this.height = value.height
    } else {
      delete this.height
    }

    this.hidden = value.hidden
    this.outlineLevel = value.outlineLevel || 0

    this.style = (value.style && JSON.parse(JSON.stringify(value.style))) || {}
  }
}

module.exports = Row
