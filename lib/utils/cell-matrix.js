const _ = require('./under-dash')
const colCache = require('./col-cache')
const Range = require('../doc/range')

const isIn = (range, address) =>
  range.sheetName === address.sheetName && range.containsEx(address)

class CellMatrix {
  constructor(template) {
    // ranges with too many cells to have an object for each
    this.bigRanges = []
    this.template = template
    this.sheets = {}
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
      if (left && range.isBig) {
        this.bigRanges.push(range)
        return
      }
      for (let row = address.top; row <= address.bottom; row++) {
        for (let col = address.left; col <= address.right; col++) {
          this.getCellAt(address.sheetName, row, col)
        }
      }
    } else {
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
    this.bigRanges = this.bigRanges.flatMap((range) =>
      isIn(range, address) ? range.without(address) : range,
    )
    const sheet = this.findSheet(address)
    if (!sheet) {
      return
    }
    const row = this.findSheetRow(sheet, address)
    if (!row) {
      return
    }
    delete row[address.col]
  }

  forEachInSheet(sheetName, callback) {
    const sheet = this.sheets[sheetName]
    if (sheet) {
      // not sheet.forEach(), which takes a step for each row above the last one
      Object.keys(sheet).forEach((key) => {
        const row = sheet[key]
        const rowNumber = Number(key)
        if (row) {
          row.forEach((cell, colNumber) => {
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

  spliceRows(sheetName, start, numDelete, numInsert) {
    this.bigRanges = this.bigRanges.flatMap((range) =>
      range.sheetName === sheetName
        ? range.spliceRows(start, numDelete, numInsert)
        : range,
    )
    const sheet = this.sheets[sheetName]
    if (sheet) {
      const inserts = []
      for (let i = 0; i < numInsert; i++) {
        inserts.push([])
      }
      sheet.splice(start, numDelete, ...inserts)
    }
  }

  spliceColumns(sheetName, start, numDelete, numInsert) {
    this.bigRanges = this.bigRanges.flatMap((range) =>
      range.sheetName === sheetName
        ? range.spliceColumns(start, numDelete, numInsert)
        : range,
    )
    const sheet = this.sheets[sheetName]
    if (sheet) {
      const inserts = []
      for (let i = 0; i < numInsert; i++) {
        inserts.push(null)
      }
      _.each(sheet, (row) => {
        row.splice(start, numDelete, ...inserts)
      })
    }
  }
}

module.exports = CellMatrix
