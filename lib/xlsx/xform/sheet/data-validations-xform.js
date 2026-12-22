const _ = require('../../../utils/under-dash')
const utils = require('../../../utils/utils')
const colCache = require('../../../utils/col-cache')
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
// takes MAY1 and start-5 for dates.
const isFormula = (text) =>
  typeof text === 'string' &&
  (Number.isNaN(Date.parse(text)) ||
    (/^[$a-z_]/i.test(text) && !/(?<![\w$])\d{4}\b/.test(text)))

function optimiseDataValidations(model) {
  // Squeeze alike data validations together into rectangular ranges
  // to reduce file size and speed up Excel load time
  const dvList = _.map(model, (dataValidation, address) => ({
    address,
    dataValidation,
    marked: false,
  }))
    // the validation of a cell can have been removed
    .filter((dv) => dv.dataValidation)
    // the shortest first, so that A2 comes before A10
    .sort(
      (a, b) =>
        a.address.length - b.address.length || _.strcmp(a.address, b.address),
    )
  const dvMap = _.keyBy(dvList, 'address')
  const matches = (dv, address) => {
    const other = dvMap[address]
    return (
      other &&
      !other.marked &&
      (dv.dataValidation === other.dataValidation ||
        _.isEqual(
          DataValidations.moveTo(dv.dataValidation, address),
          DataValidations.moveTo(other.dataValidation, address),
        ))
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
        const dataValidation = DataValidations.moveTo(
          dv.dataValidation,
          addr.dimensions ? addr.tl.address : dv.address,
        )
        if (addr.dimensions) {
          return {
            ...dataValidation,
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
  }

  get tag() {
    return 'dataValidations'
  }

  // the dates have been parsed before it was known where they are counted from
  reconcile(model, options) {
    if (!options.date1904) return
    // all cells of a validation have the same object
    new Set(Object.values(model || {})).forEach((validation) => {
      if (validation.type === 'date') {
        validation.formulae = validation.formulae.map((formula) =>
          formula instanceof Date
            ? utils.excelToDate(utils.dateToExcel(formula), true)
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
        if (value.errorStyle) {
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
          if (value.type === 'date') {
            xmlStream.writeText(
              isFormula(formula)
                ? formula
                : utils.dateToExcel(new Date(formula), this.date1904),
            )
          } else {
            xmlStream.writeText(formula)
          }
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
        const list = this._address
          .split(/\s+/g)
          .filter(Boolean)
          .map((addr) => new Range(addr.toUpperCase()))
          .filter(({ model }) => model.top && model.left)
        // the first cell of all of them together
        const origin = new Range()
        list.forEach((range) => {
          origin.expand(range.top, range.left, range.bottom, range.right)
          if (range.isBig) {
            this.model[`${range.tl}:${range.br}`] = this._dataValidation
          } else {
            range.forEachAddress((address) => {
              this.model[address] = this._dataValidation
            })
          }
        })
        DataValidations.setOrigin(this._dataValidation, origin.tl)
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
              formula = Math.trunc(formula)
              break
            case 'decimal':
              formula = Number(formula)
              break
            case 'date':
              formula = utils.excelToDate(Number(formula))
              break
            default:
              break
          }
        }
        this._dataValidation.formulae.push(formula)
        this._formula = undefined
        return true
      }
      default:
        return true
    }
  }
}

module.exports = DataValidationsXform
