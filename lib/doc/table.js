/* eslint-disable max-classes-per-file */
const _ = require('../utils/under-dash')
const colCache = require('../utils/col-cache')

class Column {
  // wrapper around column model, allowing access and manipulation
  constructor(table, column, index) {
    this.table = table
    this.column = column
    this.index = index
  }

  _set(name, value) {
    this.table.cacheState()
    this.column[name] = value
  }

  /* eslint-disable lines-between-class-members */
  get name() {
    return this.column.name
  }
  set name(value) {
    this._set('name', value)
  }

  get filterButton() {
    return this.column.filterButton
  }
  set filterButton(value) {
    this.column.filterButton = value
  }

  get style() {
    return this.column.style
  }
  set style(value) {
    // (load() gives a table no rows)
    if (this.table.table.rows) this.table.cacheState(this.column)
    this.column.style = value
  }

  get totalsRowLabel() {
    return this.column.totalsRowLabel
  }
  set totalsRowLabel(value) {
    this._set('totalsRowLabel', value)
  }

  get totalsRowFunction() {
    return this.column.totalsRowFunction
  }
  set totalsRowFunction(value) {
    this._set('totalsRowFunction', value)
  }

  get totalsRowResult() {
    return this.column.totalsRowResult
  }
  set totalsRowResult(value) {
    this._set('totalsRowResult', value)
  }

  get totalsRowFormula() {
    return this.column.totalsRowFormula
  }
  set totalsRowFormula(value) {
    this._set('totalsRowFormula', value)
  }
  /* eslint-enable lines-between-class-members */
}

// getColumn() returns an object around the column. Another table gets a copy of that.
const unwrap = (column) =>
  column instanceof Column ? _.plainCopy(unwrap(column.column)) : column

// The first column has a label in the totals row, and others can, unless they have a function
const DEFAULT_LABEL = 'Total'
const hasTotalsLabel = (column, index) =>
  (index === 0 || column.totalsRowLabel) &&
  (column.totalsRowFunction || 'none') === 'none'

class Table {
  constructor(worksheet, table) {
    this.worksheet = worksheet
    _.tag(this)
    if (table) {
      // (of its own, because a program can give the same objects to another table)
      this.table = {
        ..._.plainCopy(table),
        style: _.plainCopy(table.style),
        columns: table.columns?.map((column) => _.plainCopy(unwrap(column))),
      }
      // check things are ok first
      this._checkName(table.name)
      this._checkName(this.displayName)
      this.validate()

      this.store()
    }
  }

  // (JSON has no cycles, and a table of a file has always been without its worksheet)
  toJSON() {
    return { ...this, worksheet: undefined }
  }

  getFormula(column) {
    // get the correct formula to apply to the totals row
    const name = `${column.name}`.replace(/['#@[\]]/g, "'$&")
    switch (column.totalsRowFunction) {
      case 'none':
        return null
      case 'average':
        return `SUBTOTAL(101,${this.displayName}[${name}])`
      case 'countNums':
        return `SUBTOTAL(102,${this.displayName}[${name}])`
      case 'count':
        return `SUBTOTAL(103,${this.displayName}[${name}])`
      case 'max':
        return `SUBTOTAL(104,${this.displayName}[${name}])`
      case 'min':
        return `SUBTOTAL(105,${this.displayName}[${name}])`
      case 'stdDev':
        return `SUBTOTAL(107,${this.displayName}[${name}])`
      case 'var':
        return `SUBTOTAL(110,${this.displayName}[${name}])`
      case 'sum':
        return `SUBTOTAL(109,${this.displayName}[${name}])`
      case 'custom':
        return column.totalsRowFormula
      default:
        throw new Error(
          `Invalid Totals Row Function: ${column.totalsRowFunction}`,
        )
    }
  }

  // what the totals row has in a column
  _getTotal(column, index, { address }) {
    if (hasTotalsLabel(column, index)) return column.totalsRowLabel
    if (!this.getFormula(column)) return null
    const total = {
      formula: column.totalsRowFormula,
      result: column.totalsRowResult,
    }
    const { totalsRowFunction, totalsRowFormulaIsArray } = column
    return totalsRowFunction === 'custom' && totalsRowFormulaIsArray
      ? { ...total, shareType: 'array', ref: address }
      : total
  }

  get width() {
    // width of the table
    return this.table.columns.length
  }

  get height() {
    // height of the table data: Excel wants one row at least, which can be empty
    return Math.max(this.table.rows.length, 1)
  }

  get filterHeight() {
    // height of the table data plus optional header row
    return this.height + (this.table.headerRow ? 1 : 0)
  }

  get tableHeight() {
    // full height of the table on the sheet
    return this.filterHeight + (this.table.totalsRow ? 1 : 0)
  }

  validate() {
    const { table } = this
    // set defaults and check is valid
    const assign = (o, name, dflt) => {
      if (o[name] === undefined) {
        o[name] = dflt
      }
    }
    assign(table, 'headerRow', true)
    assign(table, 'totalsRow', false)

    assign(table, 'style', {})
    assign(table.style, 'theme', 'TableStyleMedium2')
    assign(table.style, 'showFirstColumn', false)
    assign(table.style, 'showLastColumn', false)
    assign(table.style, 'showRowStripes', false)
    assign(table.style, 'showColumnStripes', false)

    const assert = (test, message) => {
      if (!test) {
        throw new Error(message)
      }
    }
    assert(table.ref, 'Table must have ref')
    assert(table.columns, 'Table must have column definitions')
    assert(table.rows, 'Table must have row definitions')
    table.columns.forEach((column, i) => {
      if (column instanceof Column) table.columns[i] = unwrap(column)
    })

    // (a copy, as this is an object that all workbooks use)
    table.tl = { ...colCache.decodeAddress(table.ref) }
    const { row, col } = table.tl
    assert(row > 0, 'Table must be on valid row')
    assert(col > 0, 'Table must be on valid col')

    const { width, filterHeight, tableHeight } = this
    assert(
      !table.rows.some((data) => data.slice(width).some(() => true)),
      `Table ${table.name} has a row with more values than columns`,
    )

    // autoFilterRef is a range that includes optional headers only
    table.autoFilterRef = colCache.encode(
      row,
      col,
      row + filterHeight - 1,
      col + width - 1,
    )

    // tableRef is a range that includes optional headers and totals
    table.tableRef = colCache.encode(
      row,
      col,
      row + tableHeight - 1,
      col + width - 1,
    )

    const names = new Set()
    table.columns.forEach((column, i) => {
      assert(column.name, `Column ${i} must have a name`)
      const lowerCase = `${column.name}`.toLowerCase()
      assert(
        !names.has(lowerCase),
        `Table ${table.name} has two columns with the name ${column.name}`,
      )
      names.add(lowerCase)
      if (hasTotalsLabel(column, i)) {
        assign(column, 'totalsRowLabel', DEFAULT_LABEL)
      } else {
        assign(column, 'totalsRowFunction', 'none')
        column.totalsRowFormula = this.getFormula(column)
      }
    })
  }

  // restyled: the columns that got a new style, if nothing else has changed
  store(restyled) {
    // where the table needs to store table data, headers, footers in
    // the sheet...
    const assign = (cell, value, column) => {
      const { style } = column
      if (!restyled) cell.value = value
      else if (!restyled.has(column)) return
      if (!style || Object.keys(style).every((k) => cell.style[k] === style[k]))
        return
      // (after load(), many cells share a style)
      cell.style = { ..._.plainCopy(cell.style), ...style }
    }

    const { worksheet, table } = this
    const { row, col } = table.tl
    let count = 0
    if (table.headerRow) {
      const r = worksheet.getRow(row + count++)
      table.columns.forEach((column, j) => {
        // Excel wants text in every cell of the header
        assign(r.getCell(col + j), `${column.name}`, column)
      })
    }
    table.rows.forEach((data) => {
      const r = worksheet.getRow(row + count++)
      data.forEach((value, j) => {
        assign(r.getCell(col + j), value, table.columns[j])
      })
    })
    if (!table.rows.length) count++

    if (table.totalsRow) {
      const r = worksheet.getRow(row + count++)
      table.columns.forEach((column, j) => {
        const cell = r.getCell(col + j)
        assign(cell, this._getTotal(column, j, cell), column)
      })
    }
  }

  load(worksheet) {
    // where the table will read necessary features from a loaded sheet
    const { table } = this
    const { row, col } = table.tl
    let count = 0
    if (table.headerRow) {
      const r = worksheet.getRow(row + count++)
      table.columns.forEach((column, j) => {
        const cell = r.getCell(col + j)
        cell.value = column.name
      })
    }
    table.rows.forEach((data) => {
      const r = worksheet.getRow(row + count++)
      data.forEach((value, j) => {
        const cell = r.getCell(col + j)
        cell.value = value
      })
    })
    if (!table.rows.length) count++

    if (table.totalsRow) {
      const r = worksheet.getRow(row + count++)
      table.columns.forEach((column, j) => {
        const cell = r.getCell(col + j)
        const total = this._getTotal(column, j, cell)
        if (total !== null) cell.value = total
      })
    }
  }

  get model() {
    return this.table
  }

  set model(value) {
    this.table = value
  }

  // ================================================================
  // TODO: Mutating methods
  // restyled: a column, if only its style changes
  cacheState(restyled) {
    this._cache ??= {
      restyled: new Set(),
      ref: this.ref,
      styles: this.table.columns.map(({ style }) => style),
      filled: this._filled.map((data) => data.slice()),
    }
    if (restyled) this._cache.restyled?.add(restyled)
    else this._cache.restyled = undefined
  }

  // the cells that store() fills, row by row
  get _filled() {
    const { headerRow, totalsRow, columns, rows } = this.table
    return [
      ...(headerRow ? [columns] : []),
      ...(rows.length ? rows : [[]]),
      ...(totalsRow ? [columns] : []),
    ]
  }

  commit() {
    // changes may have been made that might have on-sheet effects
    if (!this._cache) {
      return
    }

    // check things are ok first
    this.validate()

    // wipe out what the table wrote before (a cell can have another value by now,
    // which a new style leaves)
    const { ref, styles, filled, restyled } = this._cache
    this._cache = undefined
    const { row, col } = colCache.decodeAddress(ref)
    const { columns } = this.table
    const next = ref === this.ref ? this._filled : []
    const partsOf = styles.map((old) =>
      Object.keys(old || {}).filter((key) => old[key]),
    )
    // (store() replaces the others)
    const lostOf = partsOf.map((keys, j) => {
      const style = columns[j]?.style || {}
      return keys.filter((key) => !(key in style))
    })
    filled.forEach((data, i) => {
      data.forEach((value, j) => {
        if (restyled && !restyled.has(columns[j])) return
        const cell = this.worksheet.getCell(row + i, col + j)
        if (!restyled) cell.value = null
        const isKept = next[i]?.[j] !== undefined
        const keys = (isKept ? lostOf : partsOf)[j]?.filter((key) =>
          _.isEqual(cell.style[key], styles[j][key]),
        )
        if (!keys?.length) return
        // (its row or column can also have a style)
        const { _row, _column } = cell
        const inherited = cell._mergeStyle(_row.style, _column.style, {})
        const style = _.plainCopy(cell.style)
        keys.forEach((key) => {
          if (inherited[key]) style[key] = inherited[key]
          else delete style[key]
        })
        cell.style = style
      })
    })

    this.store(restyled)
  }

  addRow(values, rowNumber) {
    // Add a row of data, either insert at rowNumber or append
    this.cacheState()

    if (rowNumber === undefined) {
      this.table.rows.push(values)
    } else {
      this.table.rows.splice(rowNumber, 0, values)
    }
  }

  removeRows(rowIndex, count = 1) {
    // Remove a rows of data
    this.cacheState()
    this.table.rows.splice(rowIndex, count)
  }

  getColumn(colIndex) {
    const column = _.own(this.table.columns, colIndex)
    return new Column(this, column, colIndex)
  }

  addColumn(column, values, colIndex = this.width) {
    // Add a new column, including column defn and values
    // Inserts at colNumber or adds to the right
    this.cacheState()
    const { width } = this
    const { columns } = this.table
    columns.splice(colIndex, 0, _.plainCopy(unwrap(column)))
    // (a new first column gets the default label, so the one behind it gives that up)
    const [first, second] = columns
    if (
      hasTotalsLabel(first, 0) &&
      first.totalsRowLabel === undefined &&
      second?.totalsRowLabel === DEFAULT_LABEL
    ) {
      second.totalsRowLabel = undefined
    }
    this._changeRows((row, i) => {
      // (a row can have fewer values than there are columns)
      if (row.length < width) row.length = width
      row.splice(colIndex, 0, values[i])
    })
  }

  removeColumns(colIndex, count = 1) {
    // Remove a column with data
    this.cacheState()

    this.table.columns.splice(colIndex, count)
    this._changeRows((row) => {
      row.splice(colIndex, count)
    })
  }

  // in new arrays, because the ones of the program can be in it twice, or in other tables
  _changeRows(change) {
    this.table.rows = this.table.rows.map((row, i) => {
      const copy = row.slice()
      change(copy, i)
      return copy
    })
  }

  _assign(target, prop, value) {
    this.cacheState()
    target[prop] = value
  }

  // No other table of the workbook can have the name, whatever its case. A new
  // table takes the place of the one with its name on the sheet.
  _checkName(value) {
    const { name, worksheet } = this
    const lowerCase = `${value}`.toLowerCase()
    const isTaken = (ws) =>
      Object.entries(ws.tables).some(
        ([key, table]) =>
          !(ws.id === worksheet.id && key === name) &&
          [table.name, table.displayName].some(
            (other) => `${other}`.toLowerCase() === lowerCase,
          ),
      )
    if (worksheet.workbook.worksheets.some(isTaken)) {
      throw new Error(`Table name already exists: ${value}`)
    }
  }

  _rename(prop, value) {
    const { name, table, worksheet } = this
    const own = worksheet?.getTable(name)
    const isOnSheet = !!own && _.isSame(own, this)
    if (isOnSheet) this._checkName(value)
    table[prop] = value
    if (!isOnSheet) return

    delete worksheet.tables[name]
    worksheet._setTable(this)
    // The totals have the name in their formulas. Until commit(), they are where
    // store() has put them, and a table from a file has no rows to find them below
    if (!table.totalsRow || !table.rows) return
    const { row, col } = table.tl
    const height = this._cache?.filled.length ?? this.tableHeight
    table.columns.forEach((column, i) => {
      const cell = worksheet.findCell(row + height - 1, col + i)
      if (cell?.formula && cell.formula === column.totalsRowFormula) {
        column.totalsRowFormula = this.getFormula(column)
        cell.value = { ...cell.value, formula: column.totalsRowFormula }
      }
    })
  }

  /* eslint-disable lines-between-class-members */
  get ref() {
    // (a table of a file only has the whole range)
    const { ref, tableRef = '' } = this.table
    return ref || tableRef.split(':')[0]
  }
  set ref(value) {
    this._assign(this.table, 'ref', value)
  }

  get name() {
    return this.table.name
  }
  set name(value) {
    this._rename('name', value)
  }

  get displayName() {
    return this.table.displayName || this.table.name
  }
  set displayName(value) {
    this._rename('displayName', value)
  }

  get headerRow() {
    return this.table.headerRow
  }
  set headerRow(value) {
    this._assign(this.table, 'headerRow', value)
  }

  get totalsRow() {
    return this.table.totalsRow
  }
  set totalsRow(value) {
    this._assign(this.table, 'totalsRow', value)
  }

  get theme() {
    return this.table.style.theme
  }
  set theme(value) {
    this.table.style.theme = value
  }

  get showFirstColumn() {
    return this.table.style.showFirstColumn
  }
  set showFirstColumn(value) {
    this.table.style.showFirstColumn = value
  }

  get showLastColumn() {
    return this.table.style.showLastColumn
  }
  set showLastColumn(value) {
    this.table.style.showLastColumn = value
  }

  get showRowStripes() {
    return this.table.style.showRowStripes
  }
  set showRowStripes(value) {
    this.table.style.showRowStripes = value
  }

  get showColumnStripes() {
    return this.table.style.showColumnStripes
  }
  set showColumnStripes(value) {
    this.table.style.showColumnStripes = value
  }
  /* eslint-enable lines-between-class-members */
}

module.exports = Table
