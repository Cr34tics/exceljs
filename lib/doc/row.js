'use strict'

const _ = require('../utils/under-dash')

const Enums = require('./enums')
const colCache = require('../utils/col-cache')
const utils = require('../utils/utils')
const Cell = require('./cell')

const isMerge = ({ type }) => type === Enums.ValueType.Merge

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

  // whether a cell has nothing but a style
  static isBlank({ type, isMerged, _comment }) {
    return type === Enums.ValueType.Null && !isMerged && !_comment
  }

  findCell(colNumber) {
    return this._cells[colNumber - 1]
  }

  // given {address, row, col}, find or create new cell
  getCellEx(address) {
    let cell = this._cells[address.col - 1]
    if (cell?._isRemoved) cell._comeBack()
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
    const cell = this._cells[col - 1]
    if (cell && !cell._isRemoved) return cell
    return this.getCellEx({
      address: colCache.encodeAddress(this._number, col),
      row: this._number,
      col,
    })
  }

  // (without the cells at the end that a splice has removed, see cellCount)
  _eachCell(callback, first = 0) {
    return _.eachItem(this._cells, callback, first, this.cellCount - 1)
  }

  // remove cell(s) and shift all higher cells down by count
  splice(start, count, ...inserts) {
    start = Number(start)
    count = Number(count)
    // (as in the splice of an array)
    if (count < 0) count = 0
    const nExpand = inserts.length - count
    // (or do all rows of the sheet move?)
    const isAlone = !Row.isMoving(this._worksheet)
    if (!isAlone || !nExpand || !Number.isInteger(start + nExpand)) {
      this._splice(start, count, inserts, isAlone)
      return
    }
    const putMerge = this._cutMerge(start, inserts.length ? Infinity : count)
    const putFormulas = this._takeFormulas(start, count, nExpand)
    const before = Row.moving
    Row.moving = { worksheet: this._worksheet, ends: new Map() }
    try {
      this._splice(start, count, inserts, isAlone)
    } finally {
      Row.moving = before
    }
    putMerge?.()
    putFormulas()
  }

  // A merge in this row that starts before the splice gets shorter, or the cells that move
  // there would overwrite its value. Returns what merges those that are left again.
  _cutMerge(start, count) {
    const cell = this._cells[start - 1]
    if (!cell || !isMerge(cell)) return undefined
    const ws = this._worksheet
    const { master } = cell
    if (master.row !== this._number || master.col >= start) return undefined
    if (ws._bigMerges?.find(master) || this._isMergedBelow(cell))
      return undefined

    let end = start
    const isIn = (other) =>
      other && isMerge(other) && other.master.address === master.address
    while (isIn(this._cells[end - 1])) this._cells[end++ - 1].unmerge(true)
    end = Math.max(end - count, start)
    return () => {
      for (let col = start; col < end; col++) {
        this.getCell(col).merge(master, true)
      }
      ws._resizeMerge?.(master, end - 1)
    }
  }

  // Formulas keep their text in a splice of one row: that of a cell that moves, or whose
  // first cell does. Returns what gives them to the cells that have moved.
  _takeFormulas(start, count, nExpand) {
    const ws = this._worksheet
    const isGone = ({ row, col }) => row === this._number && col >= start
    // (a streaming writer doesn't know which cells share one)
    const take = (cell) =>
      cell && ws._unshareFormula?.(cell.address, cell._value, undefined, isGone)
    const groups = new Map()
    for (let i = 0; i < count + nExpand; i++) take(this._masterAt(start + i))
    this._eachCell((cell) => {
      const { col, master } = cell
      take(master)
      if (col < start + count) return
      // (the one that gets its value)
      const target = this._masterAt(col + nExpand)
      take(target)
      const { _shared } = master
      if (!_shared) return
      const { first, formula } = _shared
      if (isMerge(cell) || target) master._ownFormula()
      else if (groups.has(first)) groups.get(first).columns.push(col)
      else groups.set(first, { formula, columns: [col] })
    }, start - 1)
    return () => {
      groups.forEach(({ formula, columns }, first) => {
        const cells = columns
          .map((col) => this.getCell(col + nExpand))
          // (one can also be the first cell of a merge)
          .filter((cell) => cell._value.model.sharedFormula === first)
        Cell.ownFormulas(cells, formula, first, ({ col }) =>
          colCache.encodeAddress(this._number, col - nExpand),
        )
      })
    }
  }

  // The first cell of the merge that has this column, unless that is the one here. (A cell
  // in a merge of whole columns can be missing.)
  _masterAt(col) {
    const cell = this._cells[col - 1]
    if (cell) return isMerge(cell) ? cell.master : undefined
    const ws = this._worksheet
    const merge = ws._bigMerges?.find({ row: this._number, col })
    return merge && ws.findCell(merge.top, merge.left)
  }

  _splice(start, count, inserts, isAlone) {
    const nExpand = inserts.length - count
    const first = start + inserts.length
    const nEnd = this.cellCount
    const endOf = (n) => Math.min(n, Math.max(first - 1, n + nExpand))
    const nLeft = endOf(nEnd)
    // A merge with cells in other rows keeps all of its cells, and its value, unless its
    // first cell goes
    const isInOther = (cell) => {
      if (!isAlone || !isMerge(cell)) return false
      const { row, col } = cell.master
      return row !== this._number || (col <= nLeft && this._isMergedBelow(cell))
    }
    const move = (col) => {
      const from = col - nExpand
      const cSrc = from > nEnd ? undefined : this._cells[from - 1]
      // (an empty one falls off at the edge of the sheet)
      if (col > colCache.MAX_COLUMN && cSrc && Row.isBlank(cSrc)) return
      const cDst = cSrc ? this.getCell(col) : this._cells[col - 1]
      if (cSrc) {
        cDst.value = cSrc._value.value
        cDst._takeFormula(cSrc)
        cDst.style = cSrc.style

        cDst._comment = cSrc._comment
      } else if (cDst && !isInOther(cDst)) {
        // its merge would count it for ever
        if (nExpand > 0) cDst.unmerge(true)
        // (the first cell of a merge stays, but empty, or the others would have none)
        if (nExpand > 0 && !cDst.isMerged) {
          this._cells[col - 1] = undefined
          return
        }
        cDst.value = null
        cDst.style = {}

        cDst._comment = undefined
      }
    }
    // from the side that the cells move to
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
      // (a merge behind the removed cells stays at its place, and one with cells in rows
      // that keep theirs)
      const stays = (cell) => {
        const { master } = cell
        if (!cell.isMerged || master.col >= start + count) return cell.isMerged
        return isAlone
          ? master.row !== this._number || this._isMergedBelow(cell)
          : cell.col <= this._endOfMerge(master, nLeft, endOf)
      }
      const ends = []
      _.eachItem(
        this._cells,
        (cell) => {
          if (!stays(cell)) ends.push(cell)
        },
        nLeft,
      )
      ends.forEach((cell) => cell.unmerge(true))
      ends.forEach((cell) => {
        this._unmergeBelow(cell)
        cell._isRemoved = true
      })
    }

    // now add the new values
    for (let i = 0; i < inserts.length; i++) {
      const cDst = this.getCell(start + i)
      cDst.value = inserts[i]
      cDst.style = {}

      cDst._comment = undefined
    }
  }

  // Where a merge ends when all rows get shorter: in the same column in each of its rows, or
  // the file would get a merge around the cells that have left it
  _endOfMerge({ address, row, col }, nLeft, endOf) {
    const { ends } = Row.moving
    if (!ends.has(address)) {
      // (the rows above this one have kept all of its cells)
      let end = row === this._number ? nLeft : Infinity
      const below = (number) => {
        const next = this._worksheet.findRow(number + 1)
        const cell = next?.findCell(col)
        return cell && isMerge(cell) && cell.master.address === address && next
      }
      // (nothing is left without the first cell)
      let next = end >= col && below(this._number)
      for (; next; next = below(next._number)) {
        end = Math.max(end, endOf(next.cellCount))
      }
      ends.set(address, end)
    }
    return ends.get(address)
  }

  _isMergedBelow({ col, master }) {
    const ws = this._worksheet
    const cell = ws.findRow?.(this._number + 1)?.findCell(col)
    if (cell && isMerge(cell)) return cell.master.address === master.address
    // (a streaming writer has a list of all merges)
    const merge = (ws._bigMerges || ws._merges)?.find(master)
    return merge?.bottom > this._number
  }

  // A value for a cell that is merged with one that is gone would be lost
  _unmergeBelow(master) {
    let row = this
    while (row && master.isMerged && !this._worksheet._bigMerges?.size) {
      row = this._worksheet.findRow?.(row.number + 1)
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
    this._eachCell((cell, index) => {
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
      const n = this.cellCount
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
    return this._valuesOf((cell) => cell.value)
  }

  // set the values by contiguous or sparse array, or by key'd object literal
  set values(value) {
    // this operation is not additive - any prior cells are removed
    const cells = this._cells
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
    this._unshareFormulas(cells, this._cells)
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

  _valuesOf(valueOf) {
    const values = []
    _.eachItem(this._cells, (cell) => {
      if (cell.type !== Enums.ValueType.Null) values[cell.col] = valueOf(cell)
    })
    return values
  }

  // returns true if the row includes at least one cell with a value
  get hasValues() {
    return _.eachItem(this._cells, (cell) => cell.type !== Enums.ValueType.Null)
  }

  // Those at the end that a splice has removed stay, because a program can have them, but
  // they only count once they have something again. (From the end, as loops read this for
  // each cell.)
  get cellCount() {
    const cells = this._cells
    let count = cells.length
    if (!cells[count - 1]?._isRemoved) return count
    const isGone = (cell) =>
      !cell ||
      (cell._isRemoved &&
        Row.isBlank(cell) &&
        !Object.keys(cell.style || {}).length)
    while (count && isGone(cells[count - 1])) count--
    return count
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
    this._eachCell((cell) => {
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
      this._outlineLevel >= this._worksheet.properties?.outlineLevelRow
    )
  }

  // =========================================================================
  get model() {
    const cells = []
    let min = 0
    let max = 0
    this._eachCell((cell) => {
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
          ...(this._autoHeight !== undefined && {
            autoHeight: this._autoHeight,
          }),
        }
      : null
  }

  set model(value) {
    this._setModel(value)
  }

  // autoHeight is the height in the file if no one has set it there. While the row has it,
  // it still adapts to its values.
  _takeHeight(height, autoHeight) {
    this.height = height
    // (most rows have none, and a file can have many rows)
    if (this._autoHeight !== autoHeight) this._autoHeight = autoHeight
  }

  // a copy of a cell's model, which can be that of a cell in another row
  _cellModelOf(model, models) {
    const { address } = model
    const { row, col } = address ? colCache.decodeAddress(address) : {}
    if (!address || row === this._number) {
      return address
        ? Cell.copyOf(model, this._worksheet, models)
        : { ...model }
    }
    const newAddress = colCache.encodeAddress(this._number, col)
    return Cell.modelAt(model, this._worksheet, newAddress, models)
  }

  // The cells that share a formula with those keep it, or follow the one that is there now
  _unshareFormulas(cells, newCells = []) {
    const ws = this._worksheet
    // (most sheets have none, and a streaming writer doesn't know them)
    if (!ws._sharers?.size) return
    _.eachItem(cells, ({ address, _value }, index) => {
      const next = newCells[index]?._value
      const isNew = ({ row }) => next?.model.formula && row === this._number
      ws._unshareFormula(address, _value, next, isNew)
    })
  }

  // (no other row has a model from a file, and copies of its cells take memory)
  _setModel(value, isLoaded) {
    if (value.number !== this._number) {
      throw new Error('Invalid row number in model')
    }
    const models = isLoaded
      ? value.cells
      : value.cells.map((model) => this._cellModelOf(model, value.cells))
    const cells = this._cells
    // (first, because others follow a formula that changes, but not one from elsewhere)
    if (models.some(({ address }, i) => address !== value.cells[i].address)) {
      this._unshareFormulas(cells)
    }
    // (a merge that has moved is listed at its old place)
    const masters = new Map()
    _.eachItem(cells, (cell) => {
      if (isMerge(cell)) masters.set(cell.address, cell.master.address)
    })
    this._clearCells()
    let previousAddress
    models.forEach((cellModel) => {
      switch (cellModel.type) {
        case Cell.Types.Merge:
          // special case - don't add this types (the merge comes later, and
          // one without a master is an empty cell in a file)
          if (cellModel.master) {
            const { address, master, style, comment } = cellModel
            const cell = this.getCellEx(colCache.decodeAddress(address))
            cell._setModel({ type: Cell.Types.Null, style, comment })
            // (or it is still there, and this is the model that the row had)
            const merge = _.own(this._worksheet._merges || {}, master)
            if (masters.get(address) === master || merge?.contains(address)) {
              this._worksheet._joinMerge?.(cell, master, true)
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
          // (a file can have a cell twice: the last one counts, and only that)
          if (isLoaded) this._cells[address.col - 1] = undefined
          this.getCellEx(address)._setModel(cellModel)
          break
        }
      }
    })
    this._unshareFormulas(cells, this._cells)

    if (utils.isSize(value.height)) {
      this._takeHeight(value.height, value.autoHeight)
    } else {
      delete this.height
    }

    this.hidden = value.hidden
    this.outlineLevel = value.outlineLevel || 0

    this.style = (value.style && JSON.parse(JSON.stringify(value.style))) || {}
  }
}

// While a splice moves cells to other rows or columns: { worksheet, ends }, with the last
// column that is left of each merge
Row.moving = undefined

// (a getter of a value that is inserted can change other worksheets)
Row.isMoving = (worksheet) =>
  Row.moving?.worksheet === worksheet ||
  (worksheet._tag !== undefined && _.isSame(Row.moving?.worksheet, worksheet))

module.exports = Row
