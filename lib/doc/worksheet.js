const _ = require('../utils/under-dash')

const colCache = require('../utils/col-cache')
const Range = require('./range')
const Cell = require('./cell')
const Row = require('./row')
const Column = require('./column')
const Enums = require('./enums')
const Image = require('./image')
const Table = require('./table')
const DataValidations = require('./data-validations')
const { makePivotTable } = require('./pivot-table')
const Encryptor = require('../utils/encryptor')
const { copyStyle } = require('../utils/copy-style')
const RangeSet = require('../utils/range-set')
const Merges = require('../xlsx/xform/sheet/merges')
const checkSheetName = require('../utils/check-sheet-name')

// A row far beyond the last one makes every loop over the rows endless
const checkRow = (number) => {
  if (number > colCache.MAX_ROW) {
    throw new Error(
      `Row ${number} is out of bounds. Excel supports rows from 1 to ${colCache.MAX_ROW}`,
    )
  }
}

// The start and count of a splice as numbers, because a text would be joined and not
// added. Without a count, the inserts replace as many rows or columns.
const numbersOf = (start, count, inserts) => [
  Math.trunc(start),
  count === undefined ? inserts.length : Math.trunc(count) || 0,
]

// The merges that a save of the model writes. Those in model.merges can have moved with
// their rows since they were made.
const mergesOf = (model) => {
  const merges = new Merges()
  model.rows.forEach((row) => {
    row.cells.forEach((cell) => {
      if (cell.master) merges.add(cell)
    })
  })
  merges.addBig(model.bigMerges)
  return merges.mergeCells
}

// The cells in each of many ranges, in one pass over the rows from top to bottom. With
// a pass for each range, a small file can take minutes. Nothing if two ranges overlap.
const findCellsIn = (ranges, rows) => {
  const cells = new Map(ranges.map((range) => [range, []]))
  const sorted = [...ranges].sort((a, b) => a.top - b.top)
  // most cells can be beside all of the ranges
  const left = ranges.reduce(
    (min, range) => Math.min(min, range.left),
    Infinity,
  )
  const right = ranges.reduce((max, range) => Math.max(max, range.right), 0)
  // the last range that has started in each group of columns, from left to right
  const started = []
  // where the first one is that ends in a column or behind it
  const find = (col) => {
    let first = 0
    let end = started.length
    while (first < end) {
      const middle = Math.floor((first + end) / 2)
      if (started[middle].right < col) first = middle + 1
      else end = middle
    }
    return first
  }
  let n = 0
  const startUntil = (row) => {
    for (; sorted[n]?.top <= row; n++) {
      const range = sorted[n]
      const first = find(range.left)
      let end = first
      for (; started[end]?.left <= range.right; end++) {
        if (started[end].bottom >= range.top) return false
      }
      started.splice(first, end - first, range)
    }
    return true
  }
  const isApart = rows.every(({ number, _cells }) => {
    if (!startUntil(number)) return false
    _.eachItem(
      _cells,
      (cell, index) => {
        const range = started[find(index + 1)]
        if (range?.left <= index + 1 && range.bottom >= number) {
          cells.get(range).push(cell)
        }
      },
      left - 1,
      right - 1,
    )
    return true
  })
  return isApart && startUntil(Infinity) ? cells : undefined
}

// Worksheet requirements
//  Operate as sheet inside workbook or standalone
//  Load and Save from file and stream
//  Access/Add/Delete individual cells
//  Manage column widths and row heights

const DEFAULT_MARGINS = {
  left: 0.7,
  right: 0.7,
  top: 0.75,
  bottom: 0.75,
  header: 0.3,
  footer: 0.3,
}

class Worksheet {
  constructor(options) {
    options = options || {}
    this._workbook = options.workbook

    // in a workbook, each sheet will have a number
    this.id = options.id
    this.orderNo = options.orderNo

    // and a name, which stays as it is in a file: Excel refuses some for a new
    // sheet that other programs write
    if (options.isLoaded && typeof options.name === 'string') {
      this._name = options.name
    } else {
      this.name = options.name
    }

    // add a state
    this.state = options.state || 'visible'

    // rows allows access organised by row. Sparse array of arrays indexed by row-1, col
    // Note: _rows is zero based. Must subtract 1 to go from cell.row to index
    this._rows = []

    // column definitions
    this._columns = null

    // column keys (addRow convenience): key ==> this._collumns index
    this._keys = {}

    // keep record of all merges
    this._merges = {}

    // and of those that can have cells that don't exist yet
    this._bigMerges = new RangeSet()

    // record of all row and column pageBreaks
    this.rowBreaks = []
    this.colBreaks = []

    // for tabColor, default row height, outline levels, etc
    this.properties = Object.assign(
      {},
      {
        defaultRowHeight: 15,
        dyDescent: 55,
        outlineLevelCol: 0,
        outlineLevelRow: 0,
      },
      options.properties,
    )

    // for all things printing
    this.pageSetup = Object.assign(
      {},
      {
        margins: { ...DEFAULT_MARGINS },
        orientation: 'portrait',
        horizontalDpi: 4294967295,
        verticalDpi: 4294967295,
        fitToPage: !!(
          options.pageSetup &&
          (options.pageSetup.fitToWidth || options.pageSetup.fitToHeight) &&
          !options.pageSetup.scale
        ),
        pageOrder: 'downThenOver',
        blackAndWhite: false,
        draft: false,
        cellComments: 'None',
        errors: 'displayed',
        scale: 100,
        fitToWidth: 1,
        fitToHeight: 1,
        paperSize: undefined,
        showRowColHeaders: false,
        showGridLines: false,
        firstPageNumber: undefined,
        horizontalCentered: false,
        verticalCentered: false,
        rowBreaks: null,
        colBreaks: null,
      },
      options.pageSetup,
    )

    this.headerFooter = Object.assign(
      {},
      {
        differentFirst: false,
        differentOddEven: false,
        oddHeader: null,
        oddFooter: null,
        evenHeader: null,
        evenFooter: null,
        firstHeader: null,
        firstFooter: null,
      },
      options.headerFooter,
    )

    this.dataValidations = new DataValidations()

    // for freezepanes, split, zoom, gridlines, etc
    this.views = options.views || []

    this.autoFilter = options.autoFilter || null

    // for images, etc
    this._media = []

    // worksheet protection
    this.sheetProtection = null

    // for tables
    this.tables = {}

    this.pivotTables = []

    this.conditionalFormattings = []
  }

  get name() {
    return this._name
  }

  set name(name) {
    if (this._name === name && name !== undefined) return

    const { _worksheets: worksheets, definedNames } = this._workbook
    const newName = checkSheetName(
      name,
      this.id,
      Object.values(worksheets).filter((worksheet) => worksheet !== this),
    )
    // a removed sheet has no names: another one can be called like it by now
    if (worksheets[this.id] === this) {
      definedNames.moveSheet(this._name, newName)
    }
    this._name = newName
  }

  get workbook() {
    return this._workbook
  }

  // when you're done with this worksheet, call this to remove from workbook
  destroy() {
    this._workbook.removeWorksheetEx(this)
  }

  // Get the bounding range of the cells in this worksheet
  get dimensions() {
    const dimensions = new Range()
    this._rows.forEach((row) => {
      if (row) {
        const rowDims = row.dimensions
        if (rowDims) {
          dimensions.expand(row.number, rowDims.min, row.number, rowDims.max)
        }
      }
    })
    this._sizedMerges.forEach(({ top, left, bottom, right }) => {
      dimensions.expand(top, left, bottom, right)
    })
    return dimensions
  }

  // =========================================================================
  // Columns

  // get the current columns array.
  get columns() {
    return this._columns
  }

  // set the columns from an array of column definitions.
  // Note: any headers defined will overwrite existing values.
  set columns(value) {
    // calculate max header row count
    this._headerRowCount = value.reduce((pv, cv) => {
      const headerCount =
        (cv.header && 1) || (cv.headers && cv.headers.length) || 0
      return Math.max(pv, headerCount)
    }, 0)

    // construct Column objects
    let count = 1
    this._keys = {}
    const columns = (this._columns = [])
    value.forEach((defn) => {
      const column = new Column(this, count++, false)
      columns.push(column)
      column.defn = defn
    })
  }

  getColumnKey(key) {
    return _.own(this._keys, key)
  }

  setColumnKey(key, value) {
    // (it would become the prototype of the other keys)
    if (key !== '__proto__') this._keys[key] = value
  }

  deleteColumnKey(key) {
    delete this._keys[key]
  }

  eachColumnKey(f) {
    _.each(this._keys, f)
  }

  // get a single column by col number. If it doesn't exist, create it and any gaps before it
  getColumn(c) {
    if (typeof c === 'string') {
      // if it matches a key'd column, return that
      const col = _.own(this._keys, c)
      if (col) return col

      // otherwise, assume letter
      c = colCache.l2n(c)
    }
    if (!this._columns) {
      this._columns = []
    }
    if (c > this._columns.length) {
      let n = this._columns.length + 1
      while (n <= c) {
        this._columns.push(new Column(this, n++))
      }
    }
    return this._columns[c - 1]
  }

  spliceColumns(from, nDelete, ...inserts) {
    const [start, count] = numbersOf(from, nDelete, inserts)
    if (Number.isNaN(start) && !inserts.length) return
    this._withoutMerges(
      new Range(1, start, colCache.MAX_ROW, colCache.MAX_COLUMN),
      () => this._spliceColumns(start, count, inserts),
      (merge) => merge.spliceColumns(start, count, inserts.length),
    )

    // account for defined names
    this.workbook.definedNames.spliceColumns(
      this.name,
      start,
      count,
      inserts.length,
    )
  }

  _spliceColumns(start, count, inserts) {
    // (a file can have no columns, and the rows below can make new ones)
    const nEnd = this._columns?.length
    // a cell can't move over the edge, so fail before any row has moved
    const nFit = colCache.MAX_COLUMN - inserts.length + count
    if (
      this._rows.some((row) => row && _.eachItem(row._cells, () => true, nFit))
    ) {
      colCache.n2l(colCache.MAX_COLUMN + 1)
    }

    if (inserts.length > 0) {
      // and so does a value that a cell can't have
      const cell = new Cell({}, {}, 'A1')
      inserts.forEach((insert) => {
        _.eachItem(insert, (value) => {
          cell.value = value
        })
      })

      const nRows = inserts.reduce(
        (n, insert) => Math.max(n, insert.length || 0),
        this._rows.length,
      )
      // must iterate over all rows, but those without a new value don't have to exist
      for (let i = 0; i < nRows; i++) {
        const values = inserts.map((insert) => insert[i] ?? null)
        if (this._rows[i] || values.some((value) => value !== null)) {
          this.getRow(i + 1).splice(start, count, ...values)
        }
      }
    } else {
      // nothing to insert, so just splice all rows
      this._rows.forEach((r) => {
        if (r) {
          r.splice(start, count)
        }
      })
    }

    // splice column definitions
    const nExpand = inserts.length - count
    const nKeep = start + count
    if (nExpand < 0) {
      for (let i = start + inserts.length; i <= nEnd; i++) {
        this.getColumn(i)._copyDefn(this._columns[i - nExpand - 1] || {})
      }
    } else if (nExpand > 0) {
      for (
        let i = Math.min(nEnd, colCache.MAX_COLUMN - nExpand);
        i >= nKeep;
        i--
      ) {
        this.getColumn(i + nExpand)._copyDefn(this.getColumn(i))
      }
    }
    for (let i = start; i < start + inserts.length; i++) {
      this.getColumn(i).defn = null
    }
    if (nExpand < 0 && nEnd >= start) {
      // (those at the end have no other column to replace them)
      this._columns.length = Math.max(
        start - 1 + inserts.length,
        nEnd + nExpand,
      )
    }
  }

  get lastColumn() {
    return this.getColumn(this.columnCount)
  }

  get columnCount() {
    let maxCount = this._sizedMerges.reduce(
      (count, { right }) => Math.max(count, right),
      0,
    )
    this.eachRow((row) => {
      maxCount = Math.max(maxCount, row.cellCount)
    })
    return maxCount
  }

  get actualColumnCount() {
    // performance nightmare - for each row, counts all the columns used
    const counts = []
    let count = 0
    this.eachRow((row) => {
      row.eachCell(({ col }) => {
        if (!counts[col]) {
          counts[col] = true
          count++
        }
      })
    })
    return count
  }

  // =========================================================================
  // Rows

  _commitRow() {
    // nop - allows streaming reader to fill a document
  }

  get _lastRowNumber() {
    // need to cope with results of splice
    const rows = this._rows
    let n = rows.length
    while (n > 0 && rows[n - 1] === undefined) {
      n--
    }
    return n
  }

  get _nextRow() {
    return this._lastRowNumber + 1
  }

  get lastRow() {
    if (this._rows.length) {
      return this._rows[this._rows.length - 1]
    }
    return undefined
  }

  // find a row (if exists) by row number
  findRow(r) {
    return this._rows[r - 1]
  }

  // find multiple rows (if exists) by row number
  findRows(start, length) {
    return this._rows.slice(start - 1, start - 1 + length)
  }

  get rowCount() {
    return this._lastRowNumber
  }

  get actualRowCount() {
    // counts actual rows that have actual data
    let count = 0
    this.eachRow(() => {
      count++
    })
    return count
  }

  // get a row by row number.
  getRow(r) {
    return this._rows[r - 1] || _.setItem(this._rows, r - 1, new Row(this, r))
  }

  // get multiple rows by row number.
  getRows(start, length) {
    if (length < 1) return undefined
    const rows = []
    for (let i = start; i < start + length; i++) {
      rows.push(this.getRow(i))
    }
    return rows
  }

  addRow(value, style = 'n') {
    const rowNo = this._nextRow
    const row = this.getRow(rowNo)
    row.values = value
    this._setStyleOption(rowNo, style[0] === 'i' ? style : 'n')
    return row
  }

  addRows(value, style = 'n') {
    const rows = []
    value.forEach((row) => {
      rows.push(this.addRow(row, style))
    })
    return rows
  }

  insertRow(from, value, style = 'n') {
    const pos = Number(from)
    this.spliceRows(pos, 0, value)
    this._setStyleOption(pos, style)
    return this.getRow(pos)
  }

  insertRows(from, values, style = 'n') {
    const pos = Number(from)
    this._replaceRows(pos, 0, [...values])
    if (style !== 'n') {
      // copy over the styles
      for (let i = 0; i < values.length; i++) {
        if (
          style[0] === 'o' &&
          this.findRow(values.length + pos + i) !== undefined
        ) {
          this._copyStyle(values.length + pos + i, pos + i, style[1] === '+')
        } else if (style[0] === 'i' && this.findRow(pos - 1) !== undefined) {
          this._copyStyle(pos - 1, pos + i, style[1] === '+')
        }
      }
    }
    return this.getRows(pos, values.length)
  }

  // set row at position to same style as of either pervious row (option 'i') or next row (option 'o')
  _setStyleOption(pos, style = 'n') {
    if (style[0] === 'o' && this.findRow(pos + 1) !== undefined) {
      this._copyStyle(pos + 1, pos, style[1] === '+')
    } else if (style[0] === 'i' && this.findRow(pos - 1) !== undefined) {
      this._copyStyle(pos - 1, pos, style[1] === '+')
    }
  }

  _copyStyle(src, dest, styleEmpty = false) {
    const rSrc = this.getRow(src)
    const rDst = this.getRow(dest)
    rDst.style = copyStyle(rSrc.style)

    if (styleEmpty) {
      // (those that neither row has don't have to exist, because they have no style)
      _.eachItem(
        rDst._cells,
        (cell, index) => {
          rSrc.getCell(index + 1)
        },
        0,
        rSrc._cells.length - 1,
      )
    }
    _.eachItem(rSrc._cells, (cell, index) => {
      if (styleEmpty || cell.type !== Enums.ValueType.Null) {
        rDst.getCell(index + 1).style = copyStyle(cell.style)
      }
    })
    rDst.height = rSrc.height
  }

  duplicateRow(rowNum, nCopies = 1, insert = false) {
    // create count duplicates of rowNum
    // either inserting new or overwriting existing rows

    const rSrc = this.getRow(Number(rowNum))
    const count = Number(nCopies)
    const inserts = new Array(count).fill(rSrc.values)
    this._replaceRows(rSrc.number + 1, insert ? 0 : count, inserts)

    // now copy styles...
    for (let i = 1; i <= count; i++) {
      this._copyStyle(rSrc.number, rSrc.number + i, true)
      const rDst = this.getRow(rSrc.number + i)
      rDst.hidden = rSrc.hidden
      rDst.outlineLevel = rSrc.outlineLevel
      _.eachItem(rSrc._cells, (cell, index) => {
        const cDst = rDst.getCell(index + 1)
        // (a copy, as a note can be an object)
        cDst.note = _.deepMerge({}, { note: cell.note }).note
        // (rSrc.values has the value of the first cell for all the merged ones)
        const { Merge } = Enums.ValueType
        if (cell.type === Merge && cDst.type !== Merge) cDst.value = null
      })
    }
  }

  spliceRows(from, nDelete, ...inserts) {
    this._replaceRows(from, nDelete, inserts)
  }

  // takes an array, because a call can't have more than about 125,000 arguments
  _replaceRows(from, nDelete, inserts) {
    const [start, count] = numbersOf(from, nDelete, inserts)
    if (Number.isNaN(start) && !inserts.length) return
    this._withoutMerges(
      new Range(start, 1, colCache.MAX_ROW, colCache.MAX_COLUMN),
      () => this._spliceRows(start, count, inserts),
      (merge) => merge.spliceRows(start, count, inserts.length),
    )

    // account for defined names
    this.workbook.definedNames.spliceRows(
      this.name,
      start,
      count,
      inserts.length,
    )
  }

  // move all of a row to another place, except for merges and names
  _moveRow(rSrc, number) {
    const rDst = this.getRow(number)
    // (first, because a cell of another merge can stay in the row)
    rDst.style = rSrc.style
    rDst.values = rSrc.values
    rDst.height = rSrc.height
    rDst.hidden = rSrc.hidden
    rDst.outlineLevel = rSrc.outlineLevel

    // (not eachCell(), which leaves out empty ones with a style or creates all of them)
    _.eachItem(rSrc._cells, (cell, index) => {
      const cDst = rDst.getCell(index + 1)
      cDst.style = cell.style
      if (cell._comment) cDst._comment = cell._comment
    })
  }

  _dropRow(number) {
    // a merge in other rows would count its cells for ever
    _.eachItem(this._rows[number - 1]?._cells || [], (cell) => {
      cell.unmerge(true)
    })
    this._rows[number - 1] = undefined
  }

  _spliceRows(start, count, inserts) {
    // too many values, or one that a cell can't have, fail here: before a row has moved
    new Set(inserts).forEach((values) => {
      new Row(this, start).values = values
    })

    // same problem as row.splice, except worse.
    const nKeep = start + count
    const nInserts = inserts.length
    const nExpand = nInserts - count
    let i
    let rSrc

    // a file can have a last row with only a height, which would go over the edge
    const nFit = Math.max(nKeep - 1, colCache.MAX_ROW - nExpand)
    if (nExpand > 0 && this._rows.length > nFit) {
      i = this._rows.length
      while (i > nFit && !this._rows[i - 1]?.hasValues) this._dropRow(i--)
      this._rows.length = this._lastRowNumber
    }
    const nEnd = this._rows.length
    if (nExpand < 0) {
      // remove rows
      for (i = nKeep; i <= nEnd; i++) {
        rSrc = this._rows[i - 1]
        if (rSrc) this._moveRow(rSrc, i + nExpand)
        this._dropRow(rSrc ? i : i + nExpand)
      }
      // those at the end have no other row to replace them
      const nReplaced = start - 1 + nInserts
      const nLeft = Math.min(nEnd, Math.max(0, nReplaced, nEnd + nExpand))
      for (i = nLeft + 1; i <= nEnd; i++) this._dropRow(i)
      this._rows.length = nLeft
      // (or a gap before them, which other functions would fill with rows)
      this._rows.length = this._lastRowNumber
    } else if (nExpand > 0) {
      // insert new cells
      for (i = nEnd; i >= nKeep; i--) {
        rSrc = this._rows[i - 1]
        if (rSrc) {
          this._moveRow(rSrc, i + nExpand)

          _.eachItem(rSrc._cells, (cell, index) => {
            // remerge cells accounting for insert offset
            if (cell.type === Enums.ValueType.Merge) {
              const { row, col } = cell.master
              const cDst = this.getCell(i + nExpand, index + 1)
              // a merge around the new rows ends above them
              if (row < nKeep) cDst.value = null
              else cDst.merge(this.getCell(row + nExpand, col))
            }
          })
        } else {
          this._dropRow(i + nExpand)
        }
      }
    }

    // now copy over the new values
    for (i = 0; i < nInserts; i++) {
      const rDst = this.getRow(start + i)
      rDst.style = {}
      rDst.values = inserts[i]
      if (i >= count) {
        // the row that was here has moved
        rDst.height = undefined
        rDst.hidden = undefined
        rDst.outlineLevel = 0
      }
    }
  }

  // iterate over every row in the worksheet, including maybe empty rows
  eachRow(options, iteratee) {
    if (!iteratee) {
      iteratee = options
      options = undefined
    }
    if (options && options.includeEmpty) {
      const n = this._rows.length
      for (let i = 1; i <= n; i++) {
        iteratee(this.getRow(i), i)
      }
    } else {
      this._rows.forEach((row) => {
        if (row && row.hasValues) {
          iteratee(row, row.number)
        }
      })
    }
  }

  // return all rows as sparse array
  getSheetValues() {
    const rows = []
    this._rows.forEach((row) => {
      if (row) {
        _.setItem(rows, row.number, row.values)
      }
    })
    return rows
  }

  // =========================================================================
  // Cells

  // returns the cell at [r,c] or address given by r. If not found, return undefined
  findCell(r, c) {
    const address = colCache.getAddress(r, c)
    const row = this._rows[address.row - 1]
    return row ? row.findCell(address.col) : undefined
  }

  // return the cell at [r,c] or address given by r. If not found, create a new one.
  getCell(r, c) {
    const address = colCache.getAddress(r, c)
    const row = this.getRow(address.row)
    return row.getCellEx(address)
  }

  // =========================================================================
  // Merge

  // convert the range defined by ['tl:br'], [tl,br] or [t,l,b,r] into a single 'merged' cell
  mergeCells(...cells) {
    const dimensions = new Range(cells)
    this._mergeCellsInternal(dimensions)
  }

  mergeCellsWithoutStyle(...cells) {
    const dimensions = new Range(cells)
    this._mergeCellsInternal(dimensions, true)
  }

  _mergeCellsInternal(dimensions, ignoreStyle) {
    const { isBig } = dimensions
    if (isBig && !this._bigMerges.size) this._updateMerges()
    // check cells aren't already merged
    _.each(this._merges, (merge) => {
      if (merge.intersects(dimensions)) {
        throw new Error('Cannot merge already merged cells')
      }
    })
    this._applyMerge(dimensions, ignoreStyle, isBig)
  }

  // Rows can have moved with their merges, which this._merges only follows if there is
  // a big one, see _takeMerges()
  _updateMerges() {
    if (!this.hasMerges) return
    this._merges = {}
    this._rows.forEach((row) => {
      _.eachItem(row?._cells || [], (cell) => {
        if (cell.type !== Enums.ValueType.Merge) return
        const { address } = cell.master
        this._merges[address] ??= new Range(address)
        this._merges[address].expand(cell.row, cell.col, cell.row, cell.col)
      })
    })
  }

  // Merge many ranges, those that get no cells last: a new cell is searched in them
  _applyMerges(merges, keepValues) {
    const big = merges.filter(({ isBig }) => isBig)
    const small = merges.filter(({ isBig }) => !isBig)
    big.forEach(({ range }) => this.getCell(range.top, range.left))
    const cells = findCellsIn(
      merges.map(({ range }) => range),
      big.length ? this._rows.filter(Boolean) : [],
    )
    if (!cells && !keepValues) {
      throw new Error('Cannot merge already merged cells')
    }
    small.forEach(({ range }) => {
      this._applyMerge(range, true, false, undefined, keepValues)
    })
    big.forEach(({ range }) => {
      this._applyMerge(range, true, true, cells?.get(range), keepValues)
    })
    this._addLastRow()
  }

  _applyMerge(dimensions, ignoreStyle, isBig, cells, keepValues) {
    const master = this.getCell(dimensions.top, dimensions.left)
    const merge = (cell) => {
      if (keepValues && cell.type !== Enums.ValueType.Null) return
      // merge all but the master cell
      if (cell !== master) cell.merge(master, ignoreStyle)
    }
    // whole columns have too many cells to give the style to each
    const isWholeColumns = dimensions.bottom === colCache.MAX_ROW
    if (isBig && (ignoreStyle || isWholeColumns)) {
      // the others follow when they are created, see _joinBigMerge()
      if (cells) cells.forEach(merge)
      else this._eachCellIn(dimensions, merge)
    } else {
      for (let i = dimensions.top; i <= dimensions.bottom; i++) {
        for (let j = dimensions.left; j <= dimensions.right; j++) {
          merge(this.getCell(i, j))
        }
      }
    }

    // index merge
    this._merges[master.address] = dimensions
    if (isBig) {
      this._bigMerges.add(dimensions)
      // it can be the only cell
      master.addMergeRef()
    }
  }

  // call back for the cells of a range that exist
  _eachCellIn({ top, left, bottom, right }, callback) {
    _.eachItem(
      this._rows,
      (row) => {
        _.eachItem(row._cells, callback, left - 1, right - 1)
      },
      top - 1,
      bottom - 1,
    )
  }

  // a new cell belongs to the merge around it
  _joinBigMerge(cell) {
    const merge = this._bigMerges.find(cell)
    if (merge) {
      const master = this.getCell(merge.top, merge.left)
      if (cell === master) master.addMergeRef()
      else cell.merge(master, true)
    }
  }

  // Take the merges in an area off their cells while its rows or columns move, and
  // put back what is left of each. If the move fails, that is all of it.
  _withoutMerges(area, move, splice) {
    const merges = this._takeMerges(area)
    let moved = false
    try {
      move()
      moved = true
    } finally {
      this._putMerges(merges, moved ? splice : (range) => [range])
    }
  }

  _takeMerges(area) {
    // if all of them have their cells, they stay on those, see _spliceRows()
    if (!this._bigMerges.size) return []

    const merges = {}
    const take = (range, isBig) => {
      const master = this.getCell(range.top, range.left)
      const { address, value, style, _comment } = master
      merges[address] = { range, isBig, value, style, _comment }
      delete this._merges[address]
      return master
    }
    // the cells tell where the others are, this._merges doesn't follow the rows
    this._eachCellIn(area, (cell) => {
      if (cell.type !== Enums.ValueType.Merge) return
      const { address } = cell.master
      if (!merges[address]) take(new Range(address))
      merges[address].range.expand(cell.row, cell.col, cell.row, cell.col)
      cell.unmerge(true)
    })
    const others = new RangeSet()
    this._bigMerges.forEach((range) => {
      if (range.intersects(area)) take(range, true).releaseMergeRef()
      else others.add(range)
    })
    this._bigMerges = others
    return Object.values(merges)
  }

  _putMerges(merges, splice) {
    if (!merges.length) return
    const moved = merges.flatMap(({ range, isBig, value, style, _comment }) => {
      const parts = splice(range)
      if (!parts.length) return []
      // rows or columns inserted in a merge become part of it, but get no cells
      const { bottom, right } = parts[parts.length - 1]
      const rest = new Range(parts[0].top, parts[0].left, bottom, right)
      const grows = rest.count > range.count
      // the value stays, also if its row or column is gone, and so do style and note
      const master = this.getCell(rest.top, rest.left)
      if (master.type === Enums.ValueType.Null) {
        master.value = value
        if (!Object.keys(master.style).length) master.style = style
        master._comment ??= _comment
      }
      return rest.count > 1 ? [{ range: rest, isBig: isBig || grows }] : []
    })
    // a cell has a value of its own if its row got new values
    this._applyMerges(moved, true)
  }

  // The merges without cells that count for the size of the sheet. Those of more than
  // 100,000 cells don't, they can have all of its rows or columns.
  get _sizedMerges() {
    return [...this._bigMerges].filter((range) => !range.isBig)
  }

  // the last row of the merges without cells, so that addRow() adds below them
  _addLastRow() {
    const last = this._sizedMerges.reduce(
      (row, { bottom }) => Math.max(row, bottom),
      0,
    )
    if (last) this.getRow(last)
  }

  _unMergeMaster(master) {
    // master is always top left of a rectangle
    const merge = this._merges[master.address]
    if (merge) {
      this._eachCellIn(merge, (cell) => cell.unmerge())
      delete this._merges[master.address]
    }
  }

  get hasMerges() {
    // return true if this._merges has a merge object
    return _.some(this._merges, Boolean)
  }

  // scan the range defined by ['tl:br'], [tl,br] or [t,l,b,r] and if any cell is part of a merge,
  // un-merge the group. Note this function can affect multiple merges and merge-blocks are
  // atomic - either they're all merged or all un-merged.
  unMergeCells(...cells) {
    const dimensions = new Range(cells)

    // a big merge can be there without any cells
    const big = this._bigMerges.touching(dimensions)
    // (before they are taken out, as a new cell counts as merged then)
    const masters = big.map((merge) => this.getCell(merge.top, merge.left))
    big.forEach((merge) => this._bigMerges.delete(merge))
    masters.forEach((master) => {
      this._unMergeMaster(master)
      master.releaseMergeRef()
    })

    // find any cells in that range and unmerge them
    this._eachCellIn(dimensions, (cell) => {
      if (cell.type === Enums.ValueType.Merge) {
        // this cell merges to another master
        this._unMergeMaster(cell.master)
      } else if (this._merges[cell.address]) {
        // this cell is a master
        this._unMergeMaster(cell)
      }
    })

    // Without a big merge, those that moved with their rows or columns are still listed at
    // their old place, and no cell has to be there now
    if (!this._bigMerges.size) {
      const { left, right, count } = dimensions
      const unMerge = (address) => this._unMergeMaster({ address })
      // (a column that a sheet can't have has no address)
      if (count <= 1000 && left > 0 && right <= colCache.MAX_COLUMN) {
        dimensions.forEachAddress(unMerge)
      } else {
        _.each(this._merges, ({ top: row, left: col }, address) => {
          if (dimensions.containsEx({ row, col })) unMerge(address)
        })
      }
    }
  }

  // ===========================================================================
  // Shared/Array Formula
  fillFormula(range, formula, results, shareType = 'shared') {
    // Define formula for top-left cell and share to rest
    const { top, left, bottom, right } = new Range(range)
    const ref = new Range(top, left, bottom, right).shortRange
    const width = right - left + 1
    const masterAddress = colCache.encodeAddress(top, left)
    const isShared = shareType === 'shared'

    // work out result accessor
    let getResult
    if (typeof results === 'function') {
      getResult = results
    } else if (Array.isArray(results)) {
      if (Array.isArray(results[0])) {
        getResult = (row, col) => results[row - top][col - left]
      } else {
        getResult = (row, col) => results[(row - top) * width + (col - left)]
      }
    } else {
      getResult = () => undefined
    }
    let first = true
    for (let r = top; r <= bottom; r++) {
      for (let c = left; c <= right; c++) {
        if (first) {
          this.getCell(r, c).value = {
            shareType,
            formula,
            ref,
            result: getResult(r, c),
          }
          first = false
        } else {
          this.getCell(r, c).value = isShared
            ? {
                sharedFormula: masterAddress,
                result: getResult(r, c),
              }
            : getResult(r, c)
        }
      }
    }
  }

  // =========================================================================
  // Images
  addImage(imageId, range) {
    const model = {
      type: 'image',
      imageId,
      range,
    }
    this._media.push(new Image(this, model))
  }

  getImages() {
    return this._media.filter((m) => m.type === 'image')
  }

  addBackgroundImage(imageId) {
    const model = {
      type: 'background',
      imageId,
    }
    // a sheet has one background
    this._media = this._media.filter((m) => m.type !== 'background')
    this._media.push(new Image(this, model))
  }

  getBackgroundImageId() {
    const image = this._media.find((m) => m.type === 'background')
    return image && image.imageId
  }

  // =========================================================================
  // Worksheet Protection
  protect(password, options) {
    // TODO: make this function truly async
    // perhaps marshal to worker thread or something
    return new Promise((resolve) => {
      if (options && 'spinCount' in options) {
        // force spinCount to be integer >= 0
        options.spinCount = Number.isFinite(options.spinCount)
          ? Math.round(Math.max(0, options.spinCount))
          : 100000
      }
      this.sheetProtection = Object.assign({ sheet: true }, options)
      if (password) {
        // it takes the place of the one in the options of a loaded sheet
        delete this.sheetProtection.passwordHash
        this.sheetProtection.algorithmName = 'SHA-512'
        this.sheetProtection.saltValue =
          Encryptor.randomBytes(16).toString('base64')
        this.sheetProtection.spinCount =
          options && 'spinCount' in options ? options.spinCount : 100000 // allow user specified spinCount
        this.sheetProtection.hashValue = Encryptor.convertPasswordToHash(
          password,
          'SHA512',
          this.sheetProtection.saltValue,
          this.sheetProtection.spinCount,
        )
      } else if (!this.sheetProtection.hashValue) {
        delete this.sheetProtection.spinCount
      }
      resolve()
    })
  }

  unprotect() {
    this.sheetProtection = null
  }

  // =========================================================================
  // Tables
  addTable(model) {
    const table = new Table(this, model)
    this._setTable(table)
    return table
  }

  _setTable(table) {
    // an assignment would make a table called __proto__ the prototype
    Object.defineProperty(this.tables, table.name, {
      value: table,
      configurable: true,
      enumerable: true,
      writable: true,
    })
  }

  getTable(name) {
    return _.own(this.tables, name)
  }

  removeTable(name) {
    delete this.tables[name]
  }

  getTables() {
    return Object.values(this.tables)
  }

  // =========================================================================
  // Pivot Tables
  addPivotTable(model) {
    console.warn(
      `Warning: Pivot Table support is experimental. 
Please leave feedback at https://github.com/exceljs/exceljs/discussions/2575`,
    )

    const pivotTable = makePivotTable(this, model)

    this.pivotTables.push(pivotTable)
    this.workbook.pivotTables.push(pivotTable)

    return pivotTable
  }

  // ===========================================================================
  // Conditional Formatting
  addConditionalFormatting(cf) {
    this.conditionalFormattings.push(cf)
  }

  removeConditionalFormatting(filter) {
    if (typeof filter === 'number') {
      this.conditionalFormattings.splice(filter, 1)
    } else if (typeof filter === 'function') {
      this.conditionalFormattings = this.conditionalFormattings.filter(filter)
    } else {
      this.conditionalFormattings = []
    }
  }

  // ===========================================================================
  // Deprecated
  get tabColor() {
    // eslint-disable-next-line no-console
    console.trace(
      'worksheet.tabColor property is now deprecated. Please use worksheet.properties.tabColor',
    )
    return this.properties.tabColor
  }

  set tabColor(value) {
    // eslint-disable-next-line no-console
    console.trace(
      'worksheet.tabColor property is now deprecated. Please use worksheet.properties.tabColor',
    )
    this.properties.tabColor = value
  }

  // ===========================================================================
  // Model

  get model() {
    const model = {
      id: this.id,
      name: this.name,
      dataValidations: this.dataValidations.model,
      properties: this.properties,
      state: this.state,
      pageSetup: this.pageSetup,
      headerFooter: this.headerFooter,
      rowBreaks: this.rowBreaks,
      colBreaks: this.colBreaks,
      views: this.views,
      autoFilter: this.autoFilter,
      media: this._media.map((medium) => medium.model),
      sheetProtection: this.sheetProtection,
      tables: Object.values(this.tables).map((table) => table.model),
      pivotTables: this.pivotTables,
      conditionalFormattings: this.conditionalFormattings,
    }

    // =================================================
    // columns
    model.cols = Column.toModel(this.columns)

    // ==========================================================
    // Rows
    const rows = (model.rows = [])
    const dimensions = (model.dimensions = new Range())
    this._rows.forEach((row) => {
      const rowModel = row && row.model
      if (rowModel) {
        // there are no cells in a row that is only hidden, for example
        if (rowModel.min || rowModel.height) {
          dimensions.expand(
            rowModel.number,
            rowModel.min || undefined,
            rowModel.number,
            rowModel.max || undefined,
          )
        }
        rows.push(rowModel)
      }
    })
    this._sizedMerges.forEach(({ top, left, bottom, right }) => {
      dimensions.expand(top, left, bottom, right)
    })

    // ==========================================================
    // Merges
    model.merges = []
    _.each(this._merges, (merge) => {
      model.merges.push(merge.range)
    })
    // those that can have cells that are not in the rows
    if (this._bigMerges.size) {
      model.bigMerges = Array.from(this._bigMerges, (merge) => merge.range)
    }

    return model
  }

  _parseRows(model) {
    this._rows = []
    this._merges = {}
    this._bigMerges = new RangeSet()
    model.rows.forEach((rowModel) => {
      checkRow(rowModel.number)
      const row = new Row(this, rowModel.number)
      _.setItem(this._rows, row.number - 1, row)
      row.model = rowModel
    })
  }

  _parseMergeCells(model) {
    // the model can be a copy of another worksheet
    const bigMerges = new Set(model.bigMerges)
    const merges = []
    _.each(model.mergeCells || mergesOf(model), (merge) => {
      const range = new Range(merge)
      checkRow(range.bottom)
      const isBig =
        range.count > 1 &&
        (bigMerges.has(range.range) ||
          range.staysRange(model.made, range.countWithRows))
      merges.push({ range, isBig })
    })
    // Do not merge styles when importing an Excel file
    // since each cell may have different styles intentionally.
    // In a copy, a cell can have a value of its own, see _putMerges().
    this._applyMerges(merges, !model.mergeCells)
  }

  // eslint-disable-next-line grouped-accessor-pairs -- getter is defined earlier in the class
  set model(value) {
    this.name = value.name
    this._columns = Column.fromModel(this, value.cols)
    // (the model has no keys)
    this.eachColumnKey((column, key) => {
      this.getColumn(column.number).key = key
    })
    this._parseRows(value)

    this._parseMergeCells(value)
    // copies, as the model can be that of another sheet
    this.dataValidations = new DataValidations(
      DataValidations.copyOf(value.dataValidations),
    )
    Object.assign(
      this,
      _.deepMerge(
        {},
        {
          properties: value.properties || {},
          rowBreaks: value.rowBreaks || [],
          colBreaks: value.colBreaks || [],
          autoFilter: value.autoFilter || null,
          sheetProtection: value.sheetProtection || null,
          conditionalFormattings: value.conditionalFormattings || [],
        },
      ),
    )
    this.pageSetup = {
      ...value.pageSetup,
      margins: { ...(value.pageSetup?.margins || DEFAULT_MARGINS) },
    }
    this.headerFooter = { ...value.headerFooter }
    this.views = (value.views || []).map((view) => ({ ...view }))
    this._media = value.media.map((medium) => new Image(this, medium))
    this.tables = {}
    value.tables.forEach((table) => {
      const t = new Table()
      t.model = {
        ...table,
        style: { ...table.style },
        // (table.getColumn() returns an object around the column)
        columns: table.columns?.map((column) => ({
          ...(column.column || column),
        })),
        rows: table.rows?.map((row) => [...row]),
      }
      this._setTable(t)
    })
    this.pivotTables = [...(value.pivotTables || [])]
  }
}

module.exports = Worksheet
