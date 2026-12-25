'use strict'

const _ = require('../utils/under-dash')

const Enums = require('./enums')
const colCache = require('../utils/col-cache')

// a column without a width has room for 8 digits, or for as many as its file says
const BASE_COLUMN_WIDTH = 8
const DEFAULT_COLUMN_WIDTH = BASE_COLUMN_WIDTH + 1

// Own properties of each column, so {...column} has them. All columns share the
// getters, because a sheet can have 16,384 columns.
const WIDTH = {
  configurable: true,
  enumerable: true,
  get() {
    return this._isDefaultWidth ? this._defaultWidth : this._width
  },
  set(value) {
    this._width = value
    this._isDefaultWidth = false
  },
}
// the width if it is the default of the worksheet
const SHEET_WIDTH = {
  configurable: true,
  enumerable: true,
  get() {
    return this._isDefaultWidth ? this._defaultWidth : undefined
  },
  set() {},
}

// Column defines the column properties for 1 column.
// This includes header rows, widths, key, (style), etc.
// Worksheet will condense the columns as appropriate during serialization
class Column {
  constructor(worksheet, number, defn) {
    this._worksheet = worksheet
    this._number = number
    this._width = undefined
    // (faster than defineProperties())
    Object.defineProperty(this, 'width', WIDTH)
    Object.defineProperty(this, '_sheetWidth', SHEET_WIDTH)
    if (defn !== false) {
      // sometimes defn will follow
      this.defn = defn
    }
  }

  get number() {
    return this._number
  }

  get worksheet() {
    return this._worksheet
  }

  get letter() {
    return colCache.n2l(this._number)
  }

  get _defaultWidth() {
    const { defaultColWidth, baseColWidth } = this._worksheet?.properties || {}
    return defaultColWidth || Number(baseColWidth || BASE_COLUMN_WIDTH) + 1
  }

  // (in a clone, or once a program has deleted it, width is a property like any other)
  get _hasDefaultWidth() {
    return this._isDefaultWidth && this.width === this._sheetWidth
  }

  get isCustomWidth() {
    return (
      this.width !== undefined &&
      (this.width !== DEFAULT_COLUMN_WIDTH ||
        this._defaultWidth !== DEFAULT_COLUMN_WIDTH) &&
      !this._hasDefaultWidth
    )
  }

  get defn() {
    return {
      header: this._header,
      key: this.key,
      width: this._hasDefaultWidth ? undefined : this.width,
      style: this.style,
      hidden: this.hidden,
      outlineLevel: this.outlineLevel,
    }
  }

  set defn(value) {
    if (value) {
      this.key = value.key
      this.width = value.width
      // (value can be a column, or a copy of one)
      this._isDefaultWidth =
        value.width === undefined || value.width === value._sheetWidth
      this.outlineLevel = value.outlineLevel
      if (value.style) {
        this.style = value.style
      } else {
        this.style = {}
      }

      // headers must be set after style
      this.header = value.header
      this._hidden = !!value.hidden
    } else {
      delete this._header
      this.key = undefined
      this.width = undefined
      this.style = {}
      this.outlineLevel = 0
      this.hidden = false
    }
  }

  // A column whose new definition has no key keeps the one that it had
  static keepKeys(worksheet, keys) {
    _.each(keys, (column, key) => {
      const next = worksheet.columns[column.number - 1]
      if (next?.key || worksheet.getColumnKey(key)) return
      ;(next ?? column).key = key
    })
  }

  // for a column whose cells have moved already, so they keep their values
  _copyDefn(column) {
    this.defn = { ...column.defn, header: undefined }
    this._header = column.header
    this._isDefaultWidth = column._hasDefaultWidth
  }

  get headers() {
    return Array.isArray(this._header) ? this._header : [this._header]
  }

  get header() {
    return this._header
  }

  set header(value) {
    if (value !== undefined) {
      this._header = value
      this.headers.forEach((text, index) => {
        this._worksheet.getCell(index + 1, this.number).value = text
      })
    } else {
      this._header = undefined
    }
  }

  get key() {
    return this._key
  }

  set key(value) {
    const column = this._key && this._worksheet.getColumnKey(this._key)
    if (column === this) {
      this._worksheet.deleteColumnKey(this._key)
    }

    this._key = value
    if (value) {
      this._worksheet.setColumnKey(this._key, this)
    }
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
      this._outlineLevel >= this._worksheet.properties?.outlineLevelCol
    )
  }

  // ===========================================================================
  // Page Breaks
  addPageBreak(top, bottom) {
    const ws = this._worksheet
    // top/bottom are 1-based row numbers; convert to 0-based min/max.
    // Use explicit null/undefined checks so that a bottom of 1 (max 0)
    // is not mistaken for "unset" and replaced with the full-height default.
    const min = top === undefined || top === null ? 0 : Math.max(0, top - 1)
    const max =
      bottom === undefined || bottom === null
        ? 1048575
        : Math.max(0, bottom - 1)
    const pb = {
      id: this._number,
      max,
      man: 1,
    }
    if (min) pb.min = min

    ws.colBreaks.push(pb)
  }

  toString() {
    return JSON.stringify({
      key: this.key,
      width: this.width,
      headers: this.headers.length ? this.headers : undefined,
    })
  }

  equivalentTo(other) {
    return (
      this.width === other.width &&
      this.hidden === other.hidden &&
      this.outlineLevel === other.outlineLevel &&
      _.isEqual(this.style, other.style)
    )
  }

  // whether a splice has removed it, and nothing has used it since then
  get _isUnused() {
    return this._isRemoved && this.isDefault && !this.key && !this.header
  }

  get isDefault() {
    if (this.isCustomWidth) {
      return false
    }
    if (this.hidden) {
      return false
    }
    if (this.outlineLevel) {
      return false
    }
    const s = this.style
    if (
      s &&
      (s.font || s.numFmt || s.alignment || s.border || s.fill || s.protection)
    ) {
      return false
    }
    return true
  }

  get headerCount() {
    return this.headers.length
  }

  eachCell(options, iteratee) {
    const colNumber = this.number
    if (!iteratee) {
      iteratee = options
      options = null
    }
    this._worksheet.eachRow(options, (row, rowNumber) => {
      iteratee(row.getCell(colNumber), rowNumber)
    })
  }

  get values() {
    const v = []
    this.eachCell((cell, rowNumber) => {
      if (cell && cell.type !== Enums.ValueType.Null) {
        _.setItem(v, rowNumber, cell.value)
      }
    })
    return v
  }

  set values(v) {
    if (!v) {
      return
    }
    const colNumber = this.number
    let offset = 0
    if (v.hasOwnProperty('0')) {
      // assume contiguous array, start at row 1
      offset = 1
    }
    v.forEach((value, index) => {
      this._worksheet.getCell(index + offset, colNumber).value = value
    })
  }

  // =========================================================================
  // styles
  _applyStyle(name, value) {
    this.style[name] = value
    this.eachCell((cell) => {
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

  // =============================================================================
  // static functions

  static toModel(columns) {
    // Convert array of Column into compressed list cols
    const cols = []
    let col = null
    if (columns) {
      columns.forEach((column, index) => {
        if (column.isDefault) {
          if (col) {
            col = null
          }
        } else if (!col || !column.equivalentTo(col)) {
          col = {
            min: index + 1,
            max: index + 1,
            width: column.width ?? column._defaultWidth,
            style: column.style,
            isCustomWidth: column.isCustomWidth,
            hidden: column.hidden,
            outlineLevel: column.outlineLevel,
            collapsed: column.collapsed,
          }
          cols.push(col)
        } else {
          col.max = index + 1
        }
      })
    }
    return cols.length ? cols : undefined
  }

  static fromModel(worksheet, cols) {
    cols = cols || []
    const columns = []
    let count = 1
    let index = 0
    /**
     * sort cols by min
     * If it is not sorted, the subsequent column configuration will be overwritten
     * */
    cols = [...cols].sort((pre, next) => pre.min - next.min)
    while (index < cols.length) {
      const col = cols[index++]
      // a file can go on far beyond the last column
      while (count < col.min && count <= colCache.MAX_COLUMN) {
        columns.push(new Column(worksheet, count++))
      }
      while (count <= Math.min(col.max, colCache.MAX_COLUMN)) {
        columns.push(new Column(worksheet, count++, col))
      }
    }
    return columns.length ? columns : null
  }
}

module.exports = Column
