const _ = require('../../../utils/under-dash')
const utils = require('../../../utils/utils')
const colCache = require('../../../utils/col-cache')
const RangeSet = require('../../../utils/range-set')
const BaseXform = require('../base-xform')
const DataValidations = require('../../../doc/data-validations')
const Range = require('../../../doc/range')

function assign(definedName, attributes, name, defaultValue) {
  const value = attributes[name]
  if (value !== undefined) {
    definedName[name] = value
  } else if (defaultValue !== undefined) {
    definedName[name] = defaultValue
  }
}

function assignBool(definedName, attributes, name, defaultValue) {
  const value = attributes[name]
  if (value !== undefined) {
    definedName[name] = utils.parseBoolean(value)
  } else if (defaultValue !== undefined) {
    definedName[name] = defaultValue
  }
}

// The text of a date validation is a formula if it isn't a date. new Date() also
// takes MAY1, start-5, TODAY()+1825 and 45000-7 for dates, so it has to look like
// one too: 2020-01-05, Jan 5 2020, Jan-05-2020 or Jan5 2020
const month =
  /(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)/
    .source
const looksLikeDate = new RegExp(
  `^\\s*(\\d{1,4}(?!\\d)|[a-z]+[.,]?\\s+\\w|${month}([./-]\\d|\\d+,?\\s+\\d))`,
  'i',
)
const isFormula = (text) =>
  typeof text === 'string' &&
  (Number.isNaN(Date.parse(text)) ||
    !looksLikeDate.test(text) ||
    // a day, not a month or a year
    Number(text) < 1000)

// A date as the format has it, up to 9999-12-31. A larger number is a time stamp.
const isDay = (limit) =>
  typeof limit === 'number' && limit >= 0 && limit < 2958466

// an address beyond the last column gives an empty range
const toRange = (address) => {
  try {
    return new Range(address.toUpperCase())
  } catch {
    return new Range()
  }
}

// a date, or the number as a text if it is too large for one
const toDate = (number, date1904) => {
  const date = utils.excelToDate(number, date1904)
  return date instanceof Date ? date : String(date)
}

function optimiseDataValidations(model) {
  // Squeeze alike data validations together into rectangular ranges
  // to reduce file size and speed up Excel load time
  const dvList = _.map(model, (dataValidation, address) => ({
    address,
    dataValidation,
    isRange: address.includes(':'),
    ...DataValidations.sourceOf(model, address),
    marked: false,
  }))
    // the validation of a cell can have been removed
    .filter((dv) => dv.dataValidation)
    // In the order of the file or the model if they can overlap, because the last one
    // wins. For cells the shortest address first, so that A2 comes before A10.
    .sort(
      (a, b) =>
        b.nLater - a.nLater ||
        b.isRange - a.isRange ||
        (a.isRange
          ? 0
          : a.address.length - b.address.length ||
            _.strcmp(a.address, b.address)),
    )
  const dvMap = _.keyBy(dvList, 'address')
  let ranges
  const isInRange = (address) => {
    ranges ??= new RangeSet(
      dvList.filter((dv) => dv.isRange).map((dv) => new Range(dv.address)),
    )
    return ranges.find(colCache.decodeAddress(address))
  }
  const moveTo = (dv, address) =>
    DataValidations.moveTo(dv.dataValidation, address, dv.origin || dv.address)
  const matches = (dv, address) => {
    const other = dvMap[address]
    if (!other || other.marked) return false
    const { dataValidation } = dv
    const isSame =
      dataValidation === other.dataValidation ||
      _.isEqual(dataValidation, other.dataValidation)
    // the same text from a program goes on with the formulas of the cells before it,
    // unless a range that comes between them has the cell too
    if (!other.origin) {
      return isSame && (dv.nLater === other.nLater || !isInRange(address))
    }
    // but one from the file keeps its own
    if (dv.nLater !== other.nLater) return false
    if (isSame && dv.origin === other.origin) return true
    // (long ones stay apart, as it takes long to move thousands of them)
    return (
      `${dataValidation.formulae}`.length <= 300 &&
      _.isEqual(moveTo(dv, address), moveTo(other, address))
    )
  }
  const matchCol = (dv, addr, height, col) => {
    for (let i = 0; i < height; i++) {
      if (!matches(dv, colCache.encodeAddress(addr.row + i, col))) {
        return false
      }
    }
    return true
  }
  return dvList
    .map((dv) => {
      if (!dv.marked) {
        const addr = colCache.decodeEx(dv.address)
        if (dv.isRange) {
          return {
            ...DataValidations.moveTo(
              dv.dataValidation,
              addr.tl.address,
              dv.origin,
            ),
            sqref: dv.address,
          }
        }

        // iterate downwards - finding matching cells
        let height = 1
        let otherAddress = colCache.encodeAddress(addr.row + height, addr.col)
        while (matches(dv, otherAddress)) {
          height++
          otherAddress = colCache.encodeAddress(addr.row + height, addr.col)
        }

        // iterate rightwards...

        let width = 1
        while (
          addr.col + width <= colCache.MAX_COLUMN &&
          matchCol(dv, addr, height, addr.col + width)
        ) {
          width++
        }

        // mark all included addresses
        for (let i = 0; i < height; i++) {
          for (let j = 0; j < width; j++) {
            otherAddress = colCache.encodeAddress(addr.row + i, addr.col + j)
            dvMap[otherAddress].marked = true
          }
        }

        const dataValidation = moveTo(dv, dv.address)
        if (height > 1 || width > 1) {
          const bottom = addr.row + (height - 1)
          const right = addr.col + (width - 1)
          return {
            ...dataValidation,
            sqref: `${dv.address}:${colCache.encodeAddress(bottom, right)}`,
          }
        }
        return {
          ...dataValidation,
          sqref: dv.address,
        }
      }
      return null
    })
    .filter(Boolean)
}

class DataValidationsXform extends BaseXform {
  constructor(options) {
    super()
    this.date1904 = options?.date1904
    this.made = options?.made
  }

  get tag() {
    return 'dataValidations'
  }

  // the dates have been parsed before it was known where they are counted from
  reconcile(model, options) {
    if (!options.date1904) return
    // all cells of a validation have the same object
    new Set(Object.values(model || {})).forEach((validation) => {
      if (validation.type === 'date' && validation.formulae) {
        validation.formulae = validation.formulae.map((formula) =>
          formula instanceof Date
            ? toDate(utils.dateToExcel(formula), true)
            : formula,
        )
      }
    })
  }

  render(xmlStream, model) {
    const optimizedModel = optimiseDataValidations(model)
    if (optimizedModel.length) {
      xmlStream.openNode('dataValidations', { count: optimizedModel.length })

      optimizedModel.forEach((value) => {
        xmlStream.openNode('dataValidation')

        if (value.type !== 'any') {
          xmlStream.addAttribute('type', value.type)

          if (
            value.operator &&
            value.type !== 'list' &&
            value.operator !== 'between'
          ) {
            xmlStream.addAttribute('operator', value.operator)
          }
          if (value.allowBlank) {
            xmlStream.addAttribute('allowBlank', '1')
          }
        }
        if (value.showInputMessage) {
          xmlStream.addAttribute('showInputMessage', '1')
        }
        if (value.promptTitle) {
          xmlStream.addAttribute('promptTitle', value.promptTitle)
        }
        if (value.prompt) {
          xmlStream.addAttribute('prompt', value.prompt)
        }
        if (value.showErrorMessage) {
          xmlStream.addAttribute('showErrorMessage', '1')
        }
        // (the format has no other, such as error)
        if (/^(stop|warning|information)$/.test(value.errorStyle)) {
          xmlStream.addAttribute('errorStyle', value.errorStyle)
        }
        if (value.errorTitle) {
          xmlStream.addAttribute('errorTitle', value.errorTitle)
        }
        if (value.error) {
          xmlStream.addAttribute('error', value.error)
        }
        xmlStream.addAttribute('sqref', value.sqref)
        ;(value.formulae || []).forEach((formula, index) => {
          xmlStream.openNode(`formula${index + 1}`)
          const limit =
            value.type === 'date' && !isFormula(formula) && !isDay(formula)
              ? utils.dateToExcel(new Date(formula), this.date1904)
              : formula
          // (as in cells, because NaN is a name in a formula)
          xmlStream.writeText(
            typeof limit === 'number' && !Number.isFinite(limit)
              ? '#NUM!'
              : limit,
          )
          xmlStream.closeNode()
        })
        xmlStream.closeNode()
      })
      xmlStream.closeNode()
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case 'dataValidations':
        this.model = {}
        this._file = { nBig: 0 }
        return true

      case 'dataValidation': {
        this._address = node.attributes.sqref
        const dataValidation = {
          type: node.attributes.type || 'any',
          formulae: [],
        }

        if (node.attributes.type) {
          assignBool(dataValidation, node.attributes, 'allowBlank')
        }
        assignBool(dataValidation, node.attributes, 'showInputMessage')
        assignBool(dataValidation, node.attributes, 'showErrorMessage')

        switch (dataValidation.type) {
          case 'any':
          case 'list':
          case 'custom':
            break
          default:
            assign(dataValidation, node.attributes, 'operator', 'between')
            break
        }
        assign(dataValidation, node.attributes, 'promptTitle')
        assign(dataValidation, node.attributes, 'prompt')
        assign(dataValidation, node.attributes, 'errorStyle')
        assign(dataValidation, node.attributes, 'errorTitle')
        assign(dataValidation, node.attributes, 'error')

        this._dataValidation = dataValidation
        return true
      }

      case 'formula1':
      case 'formula2':
        this._formula = []
        return true

      default:
        return false
    }
  }

  parseText(text) {
    if (this._formula) {
      this._formula.push(text)
    }
  }

  parseClose(name) {
    switch (name) {
      case 'dataValidations':
        return false
      case 'dataValidation': {
        if (
          !this._dataValidation.formulae ||
          !this._dataValidation.formulae.length
        ) {
          delete this._dataValidation.formulae
          delete this._dataValidation.operator
        }
        // The four known cases: 1. E4:L9 N4:U9  2.E4 L9  3. N4:U9  4. E4
        // (each only once, as a small file can repeat one a million times)
        const list = [...new Set((this._address || '').split(/\s+/g))]
          .filter(Boolean)
          .map(toRange)
          .filter(({ model }) => model.top && model.left)
        const area = new Range()
        let hasBig = false
        list.forEach((range) => {
          area.expand(range.top, range.left, range.bottom, range.right)
          if (range.count > 1 && range.staysRange(this.made)) {
            const key = `${range.tl}:${range.br}`
            // the last one is the last key too
            delete this.model[key]
            this.model[key] = this._dataValidation
            hasBig = true
          } else {
            range.forEachAddress((address) => {
              this.model[address] = this._dataValidation
            })
          }
        })
        if (hasBig) this._file.nBig++
        DataValidations.setSource(this._dataValidation, {
          area,
          nBig: this._file.nBig,
          file: this._file,
        })
        return true
      }
      case 'formula1':
      case 'formula2': {
        let formula = this._formula.join('')
        // or it is a formula, such as B1 or TODAY()
        if (formula.trim() && !Number.isNaN(Number(formula))) {
          switch (this._dataValidation.type) {
            case 'whole':
            case 'textLength':
            case 'decimal':
              formula = Number(formula)
              break
            case 'date':
              formula = toDate(Number(formula))
              break
            default:
              break
          }
        }
        // (never more than two, as a small file can have thousands)
        if (this._dataValidation.formulae.length < 2) {
          this._dataValidation.formulae.push(formula)
        }
        this._formula = undefined
        return true
      }
      default:
        return true
    }
  }
}

module.exports = DataValidationsXform
