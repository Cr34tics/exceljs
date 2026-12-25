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
const HiddenMap = require('../utils/hidden-map')
const Merges = require('../xlsx/xform/sheet/merges')
const PageMarginsXform = require('../xlsx/xform/sheet/page-margins-xform')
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
  count === undefined ? inserts.length : Math.max(Math.trunc(count) || 0, 0),
]

// The merges that a save of the model writes. Those in model.merges can have moved with
// their rows since they were made.
const mergesOf = (model) => {
  const merges = new Merges(model.rows)
  model.rows.forEach((row) => {
    row.cells.forEach((cell) => {
      if (cell.master) merges.add(cell)
    })
  })
  merges.addBig(model.bigMerges)
  return merges.mergeCells
}

// To find the merges in a worksheet._merges by their place, made when it is needed
const mergeIndexes = new HiddenMap()

// The name of the sheet that a model was read from, and the numbers of the workbooks that
// the sheet has been in. This belongs to the rows of the model, because programs put
// its parts into other models.
const origins = new HiddenMap()

// what is left of a worksheet._columns without those that a splice has removed
const usedColumns = new WeakMap()

// (a range of its own, because programs change those in worksheet._merges)
const indexed = ({ top, left, bottom, right }, key) =>
  Object.assign(new Range(top, left, bottom, right), { key })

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

class Worksheet {
  constructor(options) {
    options = options || {}
    _.tag(this)
    this._workbook = options.workbook
    // (the numbers of the workbooks that the sheet was copied from)
    this._sources = []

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

    // the addresses of the cells that share a formula, by that of its first cell. (Some
    // can have another value by now.)
    this._sharers = new Map()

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
        margins: { ...PageMarginsXform.DEFAULTS },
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
    const isThis = (ws) => ws?.id === this.id && _.isSame(ws, this)
    const newName = checkSheetName(
      name,
      this.id,
      Object.values(worksheets).filter((ws) => ws && !isThis(ws)),
    )
    // a removed sheet has no names: another one can be called like it by now
    if (isThis(worksheets[this.id])) {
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
    const columns = this._columns
    // Those at the end that a splice has removed stay, because a program can have them, but
    // they only count once they are used again
    let count = columns?.length
    while (count && columns[count - 1]._isUnused) count--
    if (count === columns?.length) return columns
    // (the same list each time, as loops read this for each cell)
    let used = usedColumns.get(columns)
    if (used?.length !== count) {
      used = columns.slice(0, count)
      usedColumns.set(columns, used)
    }
    return used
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
    const keys = this._keys
    this._keys = {}
    const columns = (this._columns = [])
    value.forEach((defn) => {
      const column = new Column(this, count++, false)
      columns.push(column)
      column.defn = defn
    })
    Column.keepKeys(this, keys)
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
    let i = Math.min(c, this._columns.length)
    while (this._columns[i - 1]?._isRemoved) {
      this._columns[i - 1]._isRemoved = false
      i--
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
      { nExpand: inserts.length - count, isInRows: true },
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
    const nEnd = this.columns?.length
    // a cell can't move over the edge, so fail before any row has moved
    const nFit = colCache.MAX_COLUMN - inserts.length + count
    const isUsed = (cell) => !Row.isBlank(cell)
    if (this._rows.some((row) => row && _.eachItem(row._cells, isUsed, nFit))) {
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
      const nLeft = Math.max(start - 1 + inserts.length, nEnd + nExpand)
      this._columns.slice(nLeft).forEach((column) => {
        column._isRemoved = true
      })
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

  // the last one with values
  get _lastUsedRow() {
    let n = this._rows.length
    while (n > 0 && !this._rows[n - 1]?.hasValues) n--
    return n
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
    if (this._rows[r - 1]) return this._rows[r - 1]
    checkRow(r)
    return _.setItem(this._rows, r - 1, new Row(this, r))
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
    if (this._lastRowNumber === colCache.MAX_ROW) {
      // (those before a gap stay, with the format of new rows)
      let last = colCache.MAX_ROW
      while (this._rows[last - 1]?.hasValues === false) last--
      this._dropRowsAfter(last)
    }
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
        rSrc.cellCount - 1,
      )
    }
    rSrc._eachCell((cell, index) => {
      if (styleEmpty || cell.type !== Enums.ValueType.Null) {
        rDst.getCell(index + 1).style = copyStyle(cell.style)
      }
    })
    rDst._takeHeight(rSrc.height, rSrc._autoHeight)
  }

  duplicateRow(rowNum, nCopies = 1, insert = false) {
    // create count duplicates of rowNum
    // either inserting new or overwriting existing rows

    const rSrc = this.getRow(Number(rowNum))
    const count = Number(nCopies)
    const { values } = rSrc
    // An array formula over several rows would overlap with its copies
    const isTall = ({ _value: { model } }) => {
      const { top, bottom } =
        (model.shareType === 'array' && Range.from(model.ref)) || {}
      return top !== bottom
    }
    rSrc.eachCell((cell) => {
      // (they have the value of the first cell for all the merged ones)
      if (cell.type === Enums.ValueType.Merge) values[cell.col] = null
      else if (isTall(cell) && !cell.isHyperlink) values[cell.col] = cell.result
    })
    const inserts = new Array(count).fill(values)
    this._replaceRows(rSrc.number + 1, insert ? 0 : count, inserts)

    // now copy styles...
    for (let i = 1; i <= count; i++) {
      this._copyStyle(rSrc.number, rSrc.number + i, true)
      const rDst = this.getRow(rSrc.number + i)
      rDst.hidden = rSrc.hidden
      rDst.outlineLevel = rSrc.outlineLevel
      rSrc._eachCell((cell, index) => {
        const cDst = rDst.getCell(index + 1)
        if (!isTall(cell)) cDst._takeFormula(cell)
        if (cell.note || cDst.note) cDst.note = _.copy(cell.note)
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
      { nExpand: inserts.length - count },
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
    // (without what a program gets with them, see keepFirst())
    rDst.values = rSrc._valuesOf((cell) => cell._value.value)
    rDst._takeHeight(rSrc.height, rSrc._autoHeight)
    rDst.hidden = rSrc.hidden
    rDst.outlineLevel = rSrc.outlineLevel

    // (not eachCell(), which leaves out empty ones with a style or creates all of them)
    rSrc._eachCell((cell, index) => {
      const cDst = rDst.getCell(index + 1)
      cDst._takeFormula(cell)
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

  // rows without values: a file can have a last one with only a height
  _dropRowsAfter(number) {
    _.eachItem(this._rows, (row) => this._dropRow(row.number), number)
    this._rows.length = this._lastRowNumber
  }

  _spliceRows(start, count, inserts) {
    // too many values, or one that a cell can't have, fail here: before a row has moved
    new Set(inserts).forEach((values) => {
      new Row(this, start).values = values
    })
    if (inserts.length) checkRow(start - 1 + inserts.length)

    // same problem as row.splice, except worse.
    const nKeep = start + count
    const nInserts = inserts.length
    const nExpand = nInserts - count
    let i
    let rSrc

    const nFit = Math.max(nKeep - 1, colCache.MAX_ROW - nExpand)
    if (nExpand > 0 && this._rows.length > nFit) {
      const nUsed = this._lastUsedRow
      if (nUsed > nFit) checkRow(nUsed + nExpand)
      this._dropRowsAfter(nFit)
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
        rDst._takeHeight()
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
    checkRow(dimensions.bottom)
    if (isBig && !this._bigMerges.size) this._updateMerges()
    // check cells aren't already merged
    const merges = this._mergesIn(dimensions)
    if (merges.some(({ isCopied }) => !isCopied)) {
      throw new Error('Cannot merge already merged cells')
    }
    // Others give way: those of a copied sheet, which a program often merges itself, and
    // those not listed here, because they moved or a program changed this._merges
    ;[dimensions, ...merges].forEach((area) => {
      this._mastersIn(area).forEach((master) => this._splitMerge(master))
    })
    this._applyMerge(dimensions, ignoreStyle, isBig)
  }

  // the merges in an area that this._merges has, and takes out those that have moved away
  _mergesIn(area) {
    const merges = this._merges
    if (!mergeIndexes.has(merges)) {
      mergeIndexes.set(merges, new RangeSet(_.map(merges, indexed)))
    }
    const index = mergeIndexes.get(merges)
    return index
      .touching(area)
      .filter((range) => {
        const merge = merges[range.key]
        let isHere = this._bigMerges.has(merge)
        this._eachCellIn(merge || {}, ({ type, master }) => {
          isHere ||=
            type === Enums.ValueType.Merge && master.address === merge.tl
        })
        if (!isHere) {
          index.delete(range)
          delete merges[range.key]
        }
        return isHere && merge.intersects(area)
      })
      .map(({ key }) => merges[key])
  }

  // the first cells of the merges that have cells in an area
  _mastersIn(area) {
    const masters = new Map()
    this._bigMerges.touching(area).forEach(({ top, left, tl }) => {
      masters.set(tl, this.getCell(top, left))
    })
    this._eachCellIn(area, ({ isMerged, master }) => {
      if (isMerged) masters.set(master.address, master)
    })
    return [...masters.values()]
  }

  // take all cells off a merge, wherever they are
  _splitMerge(master) {
    const { address, row, col } = master
    const big = this._bigMerges.find(master)
    if (big) {
      this._bigMerges.delete(big)
      master.releaseMergeRef()
    }
    delete this._merges[address]
    for (let i = row - 1; master.isMerged && i < this._rows.length; i++) {
      _.eachItem(
        this._rows[i]?._cells || [],
        (cell) => {
          if (cell.master.address === address) cell.unmerge(true)
        },
        col - 1,
      )
    }
  }

  // Rows can have moved with their merges, which this._merges only follows if there is
  // a big one, see _takeMerges()
  _updateMerges() {
    if (!this.hasMerges) return
    const old = this._merges
    this._merges = {}
    this._rows.forEach((row) => {
      _.eachItem(row?._cells || [], (cell) => {
        if (cell.type !== Enums.ValueType.Merge) return
        const { address } = cell.master
        this._listMerge(cell, old[address]?.isCopied)
      })
    })
  }

  // add a merged cell to its merge in this._merges
  _listMerge({ row, col, master: { address } }, isCopied) {
    this._merges[address] ??= Object.assign(new Range(address), { isCopied })
    mergeIndexes.set(this._merges, undefined)
    const merge = this._merges[address]
    // (those in this._bigMerges have to stay as they are)
    if (!this._bigMerges.has(merge)) merge.expand(row, col, row, col)
  }

  // Change where a merge of one row ends. (Its index can stay, as _mergesIn() looks at the
  // merge itself.)
  _resizeMerge({ address, row, col }, right) {
    if (this._merges[address]?.bottom !== row) return
    if (right > col) this._merges[address].right = right
    else delete this._merges[address]
  }

  // Merge a cell that got the model of a merged one. A merge that is listed already can be
  // at another address, because it has moved with its rows.
  _joinMerge(cell, address, isListed) {
    const master = address && this.getCell(address)
    // (the first cell of a merge can't be in another one)
    if (!master || cell.isMerged || master.type === Enums.ValueType.Merge)
      return
    if (master.address === cell.address) return
    cell.merge(master, true)
    if (!isListed) this._listMerge(cell, true)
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
      // merge all but the master cell (by address, as the worksheet can be a proxy,
      // which has a new cell as it is, and later as another proxy)
      if (cell.address !== master.address) cell.merge(master, ignoreStyle)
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
    mergeIndexes.get(this._merges)?.add(indexed(dimensions, master.address))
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
      if (cell.address === master.address) master.addMergeRef()
      else cell.merge(master, true)
    }
  }

  // Take the merges in an area off their cells while its rows or columns move, and
  // put back what is left of each. If the move fails, that is all of it.
  _withoutMerges(area, move, splice, { nExpand, isInRows }) {
    const merges = this._takeMerges(area)
    const putFormulas =
      nExpand && this._takeFormulas(area, splice, isInRows && nExpand)
    let moved = false
    const before = Row.moving
    if (nExpand) Row.moving = { worksheet: this, ends: new Map() }
    try {
      move()
      moved = true
      if (nExpand) putFormulas()
    } finally {
      Row.moving = before
      this._putMerges(merges, moved ? splice : (range) => [range])
    }
  }

  // The cells that share a formula keep it if its first cell moves or goes, or still share
  // it if the same one is before them then. Returns what gives it to them after the splice.
  // (With the number of columns that the cells move, if they do that in their rows.)
  _takeFormulas(area, splice, nColumns) {
    const groups = new Map()
    const merged = []
    const isSharing = (cell, first) =>
      cell?._value.model.sharedFormula === first
    const isBefore = (first, cell) => {
      const { row, col } = colCache.decodeAddress(first)
      return (cell.row - row || cell.col - col) > 0
    }
    const take = (cell) => {
      if (cell.isMerged) merged.push(cell)
      // (a value that moves in its row can go to the first cell of a merge)
      const { address: first, _value } = nColumns ? cell.master : cell
      const sharers = this._sharers.get(first)
      const formula = sharers && _value.model.formula
      if (!formula || groups.has(first)) return
      const isInArea = (sharer) => area.containsEx(sharer)
      this._unshareFormula(first, _value, undefined, isInArea)
      const moved = new Map()
      sharers.forEach((address) => {
        const [range] = splice(new Range(address))
        if (range) moved.set(range.tl, address)
      })
      groups.set(first, { formula, moved })
    }
    if (this._sharers.size) this._eachCellIn(area, take)
    // What goes out of a merged cell, or into one, is the value of the first one. It gets
    // its text if the cell that has the formula can change, or would not be before it.
    const own = (cell, target) => {
      const { first } = cell?._shared || {}
      if (first && (groups.has(first) || !isBefore(first, target))) {
        cell._ownFormula()
      }
    }
    merged.forEach(({ _row, col, master }) => {
      own(master, master)
      const from = nColumns && col - nColumns
      if (from >= area.left) own(_row.findCell(from)?.master, master)
    })
    return () => {
      groups.forEach(({ formula, moved }, first) => {
        const isSame = this.findCell(first)?._value.model.formula === formula
        const cells = [...moved.keys()]
          .map((address) => this.findCell(address))
          .filter((cell) => isSharing(cell, first))
          .filter((cell) => !isSame || !isBefore(first, cell))
        Cell.ownFormulas(cells, formula, first, ({ address }) =>
          moved.get(address),
        )
      })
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

  _shareFormula(address, first) {
    if (!this._sharers.has(first)) this._sharers.set(first, new Set())
    this._sharers.get(first).add(address)
  }

  // The cells that share the formula of a cell keep it when that one gets something else.
  // They follow another formula, if it is for them as well. Those that are left out stay as
  // they are.
  _unshareFormula(address, old, next, isLeftOut) {
    // (in a splice, the first cell moves to another place)
    if (!this._sharers.size || Row.isMoving(this)) return
    const sharers = this._sharers.get(address)
    const { formula: oldFormula, ref: oldRef } = (sharers && old.model) || {}
    if (!oldFormula) return
    const { formula, ref } = next?.model || {}
    const area = oldRef && Range.from(ref)
    if (formula && (!area || formula === oldFormula)) return
    const cells = []
    sharers.forEach((sharer) => {
      const cell = this.findCell(sharer)
      if (cell?._value.model.sharedFormula === address) {
        if (isLeftOut?.(cell) || (formula && area.containsEx(cell))) return
        cells.push(cell)
      }
      sharers.delete(sharer)
    })
    if (!sharers.size) this._sharers.delete(address)
    Cell.ownFormulas(cells, oldFormula, address)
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
    const old = this._media.find((m) => m.type === 'background')
    if (old) old.model = model
    else this._media.push(new Image(this, model))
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
      // force spinCount to be integer >= 0
      const spinCount = Number.isFinite(options?.spinCount)
        ? Math.round(Math.max(0, options.spinCount))
        : 100000
      this.sheetProtection = Object.assign({ sheet: true }, options)
      if (password) {
        // it takes the place of the one in the options of a loaded sheet
        delete this.sheetProtection.passwordHash
        this.sheetProtection.algorithmName = 'SHA-512'
        this.sheetProtection.saltValue =
          Encryptor.randomBytes(16).toString('base64')
        this.sheetProtection.spinCount = spinCount
        this.sheetProtection.hashValue = Encryptor.convertPasswordToHash(
          password,
          'SHA512',
          this.sheetProtection.saltValue,
          this.sheetProtection.spinCount,
        )
      } else if (!this.sheetProtection.hashValue) {
        delete this.sheetProtection.spinCount
      } else if ('spinCount' in options) {
        this.sheetProtection.spinCount = spinCount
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
    // (this can be a deep clone)
    this.dataValidations.restore?.()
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
    origins.set(rows, {
      name: this.name,
      sources: [...new Set([...this._sources, this._workbook?._tag])].filter(
        Boolean,
      ),
    })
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
    this._sharers = new Map()
    model.rows.forEach((rowModel) => {
      checkRow(rowModel.number)
      const row = new Row(this, rowModel.number)
      _.setItem(this._rows, row.number - 1, row)
      row._setModel(rowModel, model.isLoaded)
    })
  }

  _parseMergeCells(model) {
    // the model can be a copy of another worksheet
    const bigMerges = new Set(model.bigMerges)
    const merges = []
    _.each(model.mergeCells || mergesOf(model), (merge) => {
      const range = new Range(merge)
      // (it gives way to one of the program, which often merges the cells itself)
      range.isCopied = !model.mergeCells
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
    this._sources = Worksheet.originOf(value).sources
    if (value.state) this.state = value.state
    this._columns = Column.fromModel(this, value.cols)
    // (the model has no keys)
    this.eachColumnKey((column, key) => {
      this.getColumn(column.number).key = key
    })
    this._parseRows(value)

    this._parseMergeCells(value)
    const { isLoaded, dataValidations } = value
    const parts = {
      properties: value.properties || {},
      rowBreaks: value.rowBreaks || [],
      colBreaks: value.colBreaks || [],
      autoFilter: value.autoFilter || null,
      sheetProtection: value.sheetProtection || null,
      conditionalFormattings: value.conditionalFormattings || [],
    }
    // copies, as a model that is not from a file can be that of another sheet
    this.dataValidations = new DataValidations(
      isLoaded ? dataValidations : DataValidations.copyOf(dataValidations),
    )
    Object.assign(this, isLoaded ? parts : _.copy(parts))
    this.pageSetup = _.copy(value.pageSetup || {})
    // (not in an object of the program, which is no copy)
    if (this.pageSetup !== value.pageSetup) {
      PageMarginsXform.fillIn(this.pageSetup, value.pageSetup?.margins)
    }
    this.headerFooter = _.copy(value.headerFooter || {})
    this.views = _.copy(value.views || [])
    this._media = value.media.map((medium) => new Image(this, medium))
    this.tables = {}
    value.tables.forEach((table) => {
      const t = new Table(this)
      // (without copies of the styles and the values of cells)
      t.model = isLoaded ? table : _.copy(table, 3)
      this._setTable(t)
    })
    this.pivotTables = [...(value.pivotTables || [])]
  }
}

Worksheet.originOf = (model) => origins.get(model.rows) || { sources: [] }

module.exports = Worksheet
