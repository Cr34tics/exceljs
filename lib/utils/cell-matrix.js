const _ = require('./under-dash')
const colCache = require('./col-cache')
const Range = require('../doc/range')

const isIn = (range, address) =>
  range.sheetName === address.sheetName && range.containsEx(address)

// Array#splice() takes a step for each place up to the last one, also for empty ones
const splice = (items, start, numDelete, numInsert, max) => {
  const result = []
  Object.keys(items).forEach((key) => {
    const from = Number(key)
    const to = from < start ? from : from + numInsert - numDelete
    if ((from < start || from >= start + numDelete) && to <= max) {
      result[to] = items[key]
    }
  })
  return result
}

class CellMatrix {
  constructor(template) {
    // whole rows, and ranges with too many cells to have an object for each
    this.bigRanges = []
    this.template = template
    // by sheet name, which a file can set to __proto__
    this.sheets = Object.create(null)
  }

  addCell(addressStr) {
    this.addCellEx(colCache.decodeEx(addressStr))
  }

  getCell(addressStr) {
    return this.findCellEx(colCache.decodeEx(addressStr), true)
  }

  findCell(addressStr) {
    return this.findCellEx(colCache.decodeEx(addressStr), false)
  }

  findCellAt(sheetName, rowNumber, colNumber) {
    const sheet = this.sheets[sheetName]
    const row = sheet && sheet[rowNumber]
    return row && row[colNumber]
  }

  addCellEx(address) {
    if (address.top) {
      const { sheetName, top, left, bottom, right } = address
      const range = new Range(top, left, bottom, right, sheetName)
      // there is no left in a reference in lower case, which has no cells
      if (left && (range.isBig || range.isWholeRows)) {
        this.bigRanges.push(range)
        return
      }
      for (let row = address.top; row <= address.bottom; row++) {
        for (let col = address.left; col <= address.right; col++) {
          this.getCellAt(address.sheetName, row, col)
        }
      }
    } else if (address.row && address.col) {
      this.findCellEx(address, true)
    }
  }

  getCellEx(address) {
    return this.findCellEx(address, true)
  }

  findCellEx(address, create) {
    if (this.bigRanges.some((range) => isIn(range, address))) {
      return address
    }
    const sheet = this.findSheet(address, create)
    const row = this.findSheetRow(sheet, address, create)
    return this.findRowCell(row, address, create)
  }

  getCellAt(sheetName, rowNumber, colNumber) {
    const sheet = this.sheets[sheetName] || (this.sheets[sheetName] = [])
    const row = sheet[rowNumber] || (sheet[rowNumber] = [])
    const cell =
      row[colNumber] ||
      (row[colNumber] = {
        sheetName,
        address: colCache.n2l(colNumber) + rowNumber,
        row: rowNumber,
        col: colNumber,
      })
    return cell
  }

  removeCellEx(address) {
    this.bigRanges = this.bigRanges.flatMap((range) => range.without(address))
    const { sheetName, row, col } = address
    const { top = row, left = col, bottom = row, right = col } = address
    const rows = (this.sheets[sheetName] || []).slice(top, bottom + 1)
    Object.values(rows).forEach((cells) => {
      Object.keys(cells).forEach((key) => {
        if (key >= left && key <= right) delete cells[key]
      })
    })
  }

  forEachInSheet(sheetName, callback) {
    const sheet = this.sheets[sheetName]
    if (sheet) {
      // not forEach() on the arrays, which takes a step for each place up to the
      // last one, also for empty ones
      Object.keys(sheet).forEach((key) => {
        const row = sheet[key]
        const rowNumber = Number(key)
        if (row) {
          Object.keys(row).forEach((colKey) => {
            const cell = row[colKey]
            const colNumber = Number(colKey)
            if (cell) {
              callback(cell, rowNumber, colNumber)
            }
          })
        }
      })
    }
  }

  forEach(callback) {
    _.each(this.sheets, (sheet, sheetName) => {
      this.forEachInSheet(sheetName, callback)
    })
  }

  map(callback) {
    const results = []
    this.forEach((cell) => {
      results.push(callback(cell))
    })
    return results
  }

  findSheet(address, create) {
    const name = address.sheetName
    if (this.sheets[name]) {
      return this.sheets[name]
    }
    if (create) {
      return (this.sheets[name] = [])
    }
    return undefined
  }

  findSheetRow(sheet, address, create) {
    const { row } = address
    if (sheet && sheet[row]) {
      return sheet[row]
    }
    if (create) {
      return (sheet[row] = [])
    }
    return undefined
  }

  findRowCell(row, address, create) {
    const { col } = address
    if (row && row[col]) {
      return row[col]
    }
    if (create) {
      return (row[col] = this.template
        ? Object.assign(address, JSON.parse(JSON.stringify(this.template)))
        : address)
    }
    return undefined
  }

  // give the cells of a sheet to one with another name, whatever the case of the
  // old one: Excel ignores it too
  moveSheet(from, to) {
    const lowerCase = from.toLowerCase()
    Object.keys(this.sheets).forEach((name) => {
      if (name === to || name.toLowerCase() !== lowerCase) return
      this.forEachInSheet(name, (cell, row, col) => {
        this.getCellAt(to, row, col)
      })
      delete this.sheets[name]
    })
    this.bigRanges.forEach((range) => {
      if (range.sheetName?.toLowerCase() === lowerCase) range.sheetName = to
    })
  }

  spliceRows(sheetName, start, numDelete, numInsert) {
    this.bigRanges = this.bigRanges.flatMap((range) =>
      range.sheetName !== sheetName ||
      // whole columns stay whole
      (range.top === 1 && range.bottom === colCache.MAX_ROW)
        ? range
        : range.spliceRows(start, numDelete, numInsert),
    )
    const sheet = this.sheets[sheetName]
    if (sheet) {
      this.sheets[sheetName] = splice(
        sheet,
        start,
        numDelete,
        numInsert,
        colCache.MAX_ROW,
      )
    }
  }

  spliceColumns(sheetName, start, numDelete, numInsert) {
    this.bigRanges = this.bigRanges.flatMap((range) =>
      range.sheetName !== sheetName || range.isWholeRows
        ? range
        : range.spliceColumns(start, numDelete, numInsert),
    )
    const sheet = this.sheets[sheetName]
    if (sheet) {
      Object.keys(sheet).forEach((row) => {
        sheet[row] = splice(
          sheet[row],
          start,
          numDelete,
          numInsert,
          colCache.MAX_COLUMN,
        )
      })
    }
  }
}

module.exports = CellMatrix
