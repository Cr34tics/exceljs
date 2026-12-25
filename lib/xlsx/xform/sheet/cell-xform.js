const _ = require('../../../utils/under-dash')
const utils = require('../../../utils/utils')
const colCache = require('../../../utils/col-cache')
const { slideFormula, sourceOf } = require('../../../utils/shared-formula')
const BaseXform = require('../base-xform')
const Range = require('../../../doc/range')
const Enums = require('../../../doc/enums')

const RichTextXform = require('../strings/rich-text-xform')

function getValueType(v) {
  if (v === null || v === undefined) {
    return Enums.ValueType.Null
  }
  if (v instanceof String || typeof v === 'string') {
    return Enums.ValueType.String
  }
  if (typeof v === 'number') {
    return Enums.ValueType.Number
  }
  if (typeof v === 'boolean') {
    return Enums.ValueType.Boolean
  }
  if (_.isDate(v)) {
    return Enums.ValueType.Date
  }
  if (v.text && v.hyperlink) {
    return Enums.ValueType.Hyperlink
  }
  if (v.formula) {
    return Enums.ValueType.Formula
  }
  if (v.error) {
    return Enums.ValueType.Error
  }
  throw new Error('I could not understand type of value')
}

// A cell with a link can also have a formula, or a value that isn't text.
// load() puts the result or value in the text of the link.
function getWrittenType(model) {
  const { type, text } = model
  if (
    type === Enums.ValueType.Formula ||
    model.sharedFormula ||
    model.formula
  ) {
    return Enums.ValueType.Formula
  }
  return type === Enums.ValueType.Hyperlink &&
    (typeof text === 'boolean' ||
      Number.isFinite(_.isDate(text) ? text.getTime() : text) ||
      (text && text.error))
    ? getValueType(text)
    : type
}

function getEffectiveCellType(cell) {
  switch (cell.type) {
    case Enums.ValueType.Formula:
      return getValueType(cell.result)
    case Enums.ValueType.Hyperlink:
      return _.isDate(cell.text) ? Enums.ValueType.Date : cell.type
    default:
      return cell.type
  }
}

// The format has no NaN, Infinity or invalid date
const isWritable = (v) =>
  !(typeof v === 'number' || _.isDate(v)) || Number.isFinite(Number(v))

// The cells of an array formula start at its own cell. (One that has moved to another cell
// still has the range of the old place.)
const arrayRefOf = ({ ref, address }) => {
  const { top, left, bottom, right } = Range.from(ref) || new Range(address)
  const { row, col } = colCache.decodeAddress(address)
  const lastRow = Math.min(row + bottom - top, colCache.MAX_ROW)
  const lastCol = Math.min(col + right - left, colCache.MAX_COLUMN)
  return new Range(row, col, lastRow, lastCol).shortRange
}

// The cells that share a formula, as far as its own cell tells. (One that has moved to
// another cell can still have the range of the old place, and some programs count from the
// first cell of the range.)
const rangeOf = ({ ref, address }) => {
  const range = Range.from(ref)
  return range?.tl === address ? range : new Range(address)
}

const countLost = (formula) => formula.split('#REF!').length

// The next cell with the formula of a cell shares its text
const share = (master, model, options) => {
  if (master.si === undefined) {
    if (!sourceOf(master)) master.shareType = 'shared'
    master.si = options.siFormulae++
    master.range = rangeOf(master)
  }
  master.range?.expandToAddress(model.address)
  model.si = master.si
  // (others can share the formula of this one)
  if (sourceOf(model)) {
    Object.assign(model, { range: master.range, isSharing: true })
  }
}

class CellXform extends BaseXform {
  constructor() {
    super()

    this.richTextXForm = new RichTextXform()
  }

  get tag() {
    return 'c'
  }

  // The model stays between saves, so also reset what the last save has set
  prepare(model, options) {
    model.styleId =
      options.styles.addStyleModel(
        model.style || {},
        getEffectiveCellType(model),
      ) || undefined

    if (model.comment) {
      options.comments.push({ ...model.comment, ref: model.address })
    }

    switch (model.type) {
      case Enums.ValueType.String:
      case Enums.ValueType.RichText:
        if (options.sharedStrings) {
          model.ssId = options.sharedStrings.add(model.value)
        }
        break

      case Enums.ValueType.Date:
        model.date1904 = options.date1904
        break

      case Enums.ValueType.Hyperlink:
        if (getWrittenType(model) === Enums.ValueType.Formula) {
          model.result = model.text
          this.prepareFormula(model, options)
        } else if (getWrittenType(model) !== model.type) {
          model.value = model.text
          model.date1904 = options.date1904
        } else if (
          options.sharedStrings &&
          model.text !== undefined &&
          model.text !== null
        ) {
          model.ssId = options.sharedStrings.add(model.text)
        }
        options.hyperlinks.push({
          address: model.address,
          target: model.hyperlink,
          tooltip: model.tooltip,
        })
        break

      case Enums.ValueType.Merge:
        options.merges.add(model)
        break

      case Enums.ValueType.Formula:
        this.prepareFormula(model, options)
        break

      default:
        break
    }
  }

  prepareFormula(model, options) {
    // in case valueType is date
    model.date1904 = options.date1904
    model.si = undefined
    // (each key more in all of the cells takes much memory)
    ;['translated', 'range', 'isSharing'].forEach((key) => {
      if (model[key]) model[key] = undefined
    })

    if (sourceOf(model) && !model.shareType) {
      this.prepareLongFormula(model, options)
      options.formulae[model.address] = model
      return
    }
    if (model.formula) {
      if (model.shareType === 'shared') {
        model.si = options.siFormulae++
        model.range = rangeOf(model)
      }
      options.formulae[model.address] = model
      return
    }
    if (!model.sharedFormula) {
      return
    }

    const master = options.formulae[model.sharedFormula]
    if (!master) {
      throw new Error(
        `Shared Formula master must exist above and or left of clone for cell ${model.address}`,
      )
    }
    // One that shares the text of another cell can have lost references beyond the edge of
    // the sheet. Then it gets a text of its own, for those that have its formula.
    if (master.isSharing && !options.masters.has(master)) {
      options.masters.set(master)
      if (countLost(master.formula) > countLost(sourceOf(master).formula)) {
        master.si = undefined
        master.isSharing = undefined
      }
    }
    // An array formula can't become shared, and neither can one that the
    // streaming writer has written: write this cell with its own formula
    if (
      master.shareType === 'array' ||
      options.isFinal?.(master, model.address)
    ) {
      model.translated = {
        formula: slideFormula(master.formula, master.address, model.address),
        date1904: model.date1904,
      }
      return
    }
    share(master, model, options)
  }

  // Cells that had shared a long formula, before they have moved or their first cell has,
  // share it in the file where it is still the same one
  prepareLongFormula(model, options) {
    const { formula, from, to } = sourceOf(model)
    const [first, old, here] = [from, to, model.address].map((at) =>
      colCache.decodeAddress(at),
    )
    const place = `${first.row + here.row - old.row},${first.col + here.col - old.col}`
    if (!options.masters.has(formula)) options.masters.set(formula, new Map())
    const masters = options.masters.get(formula)
    const master = masters.get(place)
    // (none of them can be left of the one that has the text, see rangeOf())
    if (master && here.col >= colCache.decodeAddress(master.address).col) {
      share(master, model, options)
    } else if (countLost(model.formula) === countLost(formula)) {
      // (others can still have what this one has lost beyond the edge of the sheet)
      masters.set(place, model)
    }
  }

  renderFormula(xmlStream, model) {
    let attrs = null
    const isShared = model.range || model.shareType === 'shared'
    const isFirst =
      isShared && !model.isSharing && (sourceOf(model) || model.formula)
    if (isFirst) {
      const ref = model.range?.shortRange || model.ref
      attrs = { t: 'shared', ref, si: model.si }
    } else if (model.shareType === 'array' && model.formula) {
      attrs = { t: 'array', ref: arrayRefOf(model) }
    } else if (model.si !== undefined) {
      attrs = { t: 'shared', si: model.si }
    }

    const text = model.si === undefined || isFirst ? model.formula : undefined

    switch (getValueType(model.result)) {
      case Enums.ValueType.Null: // ?
        xmlStream.leafNode('f', attrs, text)
        break

      case Enums.ValueType.String:
        // oddly, formula results don't ever use shared strings
        xmlStream.addAttribute('t', 'str')
        xmlStream.leafNode('f', attrs, text)
        xmlStream.leafNode('v', null, model.result)
        break

      case Enums.ValueType.Number:
        xmlStream.leafNode('f', attrs, text)
        xmlStream.leafNode('v', null, model.result)
        break

      case Enums.ValueType.Boolean:
        xmlStream.addAttribute('t', 'b')
        xmlStream.leafNode('f', attrs, text)
        xmlStream.leafNode('v', null, model.result ? 1 : 0)
        break

      case Enums.ValueType.Error:
        xmlStream.addAttribute('t', 'e')
        xmlStream.leafNode('f', attrs, text)
        xmlStream.leafNode('v', null, model.result.error)
        break

      case Enums.ValueType.Date:
        xmlStream.leafNode('f', attrs, text)
        xmlStream.leafNode(
          'v',
          null,
          utils.dateToExcel(model.result, model.date1904),
        )
        break

      // case Enums.ValueType.Hyperlink: // ??
      // case Enums.ValueType.Formula:
      default:
        throw new Error('I could not understand type of value')
    }
  }

  render(xmlStream, model) {
    // what Excel makes of a calculation without a number as its result
    const value = { error: '#NUM!' }
    if (!isWritable(model.value)) {
      model = { ...model, type: Enums.ValueType.Error, value }
    } else if (!isWritable(model.result)) {
      model = { ...model, result: value }
    }

    if (model.type === Enums.ValueType.Null && !model.styleId) {
      // if null and no style, exit
      return
    }

    xmlStream.openNode('c')
    xmlStream.addAttribute('r', model.address)

    if (model.styleId) {
      xmlStream.addAttribute('s', model.styleId)
    }

    switch (getWrittenType(model)) {
      case Enums.ValueType.Null:
        break

      case Enums.ValueType.Number:
        xmlStream.leafNode('v', null, model.value)
        break

      case Enums.ValueType.Boolean:
        xmlStream.addAttribute('t', 'b')
        xmlStream.leafNode('v', null, model.value ? '1' : '0')
        break

      case Enums.ValueType.Error:
        xmlStream.addAttribute('t', 'e')
        xmlStream.leafNode('v', null, model.value.error)
        break

      case Enums.ValueType.String:
      case Enums.ValueType.RichText:
        if (model.ssId !== undefined) {
          xmlStream.addAttribute('t', 's')
          xmlStream.leafNode('v', null, model.ssId)
        } else if (model.value && model.value.richText) {
          xmlStream.addAttribute('t', 'inlineStr')
          xmlStream.openNode('is')
          model.value.richText.forEach((text) => {
            this.richTextXForm.render(xmlStream, text)
          })
          xmlStream.closeNode('is')
        } else {
          xmlStream.addAttribute('t', 'str')
          xmlStream.leafNode('v', null, model.value)
        }
        break

      case Enums.ValueType.Date:
        xmlStream.leafNode(
          'v',
          null,
          utils.dateToExcel(model.value, model.date1904),
        )
        break

      case Enums.ValueType.Hyperlink:
        if (model.ssId !== undefined) {
          xmlStream.addAttribute('t', 's')
          xmlStream.leafNode('v', null, model.ssId)
        } else {
          xmlStream.addAttribute('t', 'str')
          xmlStream.leafNode('v', null, model.text)
        }
        break

      case Enums.ValueType.Formula:
        this.renderFormula(
          xmlStream,
          model.translated
            ? { ...model.translated, result: model.result }
            : model,
        )
        break

      case Enums.ValueType.Merge:
        // nothing to add
        break

      default:
        break
    }

    xmlStream.closeNode() // </c>
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    switch (node.name) {
      case 'c':
        // const address = colCache.decodeAddress(node.attributes.r);
        this.model = {
          address: node.attributes.r,
        }
        this.t = node.attributes.t
        if (node.attributes.s) {
          this.model.styleId = parseInt(node.attributes.s, 10)
        }
        return true

      case 'f':
        // the cells of a what-if table have no formula, only the way to get one
        if (node.attributes.t === 'dataTable') return true
        this.currentNode = 'f'
        this.model.si = node.attributes.si
        this.model.shareType = node.attributes.t
        this.model.ref = node.attributes.ref
        return true

      case 'v':
        this.currentNode = 'v'
        return true

      case 't':
        // the text of a phonetic run is not part of the value
        if (this.currentNode !== 'rPh') this.currentNode = 't'
        return true

      case 'rPh':
        this.currentNode = 'rPh'
        return true

      case 'r':
        this.parser = this.richTextXForm
        this.parser.parseOpen(node)
        return true

      default:
        return false
    }
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
      return
    }
    switch (this.currentNode) {
      case 'f':
        this.model.formula = this.model.formula
          ? this.model.formula + text
          : text
        break
      case 'v':
      case 't':
        if (this.model.value && this.model.value.richText) {
          this.model.value.richText.text = this.model.value.richText.text
            ? this.model.value.richText.text + text
            : text
        } else {
          this.model.value = this.model.value ? this.model.value + text : text
        }
        break
      default:
        break
    }
  }

  parseClose(name) {
    switch (name) {
      case 'c': {
        const { model } = this

        // first guess on cell type
        if (model.formula || model.shareType) {
          model.type = Enums.ValueType.Formula
          if (model.value !== undefined) {
            if (this.t === 'str') {
              model.result = utils.xmlDecode(model.value)
            } else if (this.t === 'b') {
              model.result = BaseXform.toBoolValue(
                model.value.trim().toLowerCase(),
              )
            } else if (this.t === 'e') {
              model.result = { error: model.value }
            } else if (this.t === 'd') {
              model.result = utils.isoToDate(model.value)
            } else {
              model.result = parseFloat(model.value)
            }
            model.value = undefined
          }
        } else if (model.value !== undefined) {
          switch (this.t) {
            case 's':
              model.type = Enums.ValueType.String
              model.value = parseInt(model.value, 10)
              break
            case 'str':
              model.type = Enums.ValueType.String
              model.value = utils.xmlDecode(model.value)
              break
            case 'inlineStr':
              model.type = Enums.ValueType.String
              break
            case 'b':
              model.type = Enums.ValueType.Boolean
              model.value = BaseXform.toBoolValue(
                model.value.trim().toLowerCase(),
              )
              break
            case 'e':
              model.type = Enums.ValueType.Error
              model.value = { error: model.value }
              break
            case 'd':
              model.value = utils.isoToDate(model.value)
              model.type = getValueType(model.value)
              break
            default:
              model.type = Enums.ValueType.Number
              model.value = parseFloat(model.value)
              break
          }
        } else if (model.styleId) {
          model.type = Enums.ValueType.Null
        } else {
          model.type = Enums.ValueType.Merge
        }
        return false
      }

      case 'rPh':
      case 'f':
      case 'v':
      case 'is':
        // an empty text, but a cell without v and is has none
        if (name === 'is' || (name === 'v' && this.t === 'str')) {
          this.model.value = this.model.value || ''
        }
        this.currentNode = undefined
        return true

      case 't':
        if (this.parser) {
          this.parser.parseClose(name)
          return true
        }
        this.currentNode = undefined
        return true

      case 'r':
        this.model.value = this.model.value || {}
        this.model.value.richText = this.model.value.richText || []
        this.model.value.richText.push(this.parser.model)
        this.parser = undefined
        this.currentNode = undefined
        return true

      default:
        if (this.parser) {
          this.parser.parseClose(name)
        }
        return true
    }
  }

  reconcile(model, options) {
    const style =
      model.styleId &&
      options.styles &&
      options.styles.getStyleModel(model.styleId)
    if (style) {
      model.style = style
    }
    if (model.styleId !== undefined) {
      model.styleId = undefined
    }

    switch (model.type) {
      case Enums.ValueType.String:
        if (typeof model.value === 'number') {
          model.value = options.sharedStrings?.getString(model.value)
        }
        if (model.value === undefined) {
          model.type = Enums.ValueType.Null
        } else if (model.value.richText) {
          model.type = Enums.ValueType.RichText
        }
        break

      case Enums.ValueType.Number:
        if (style && utils.isDateFmt(style.numFmt)) {
          model.value = utils.excelToDate(model.value, options.date1904)
          if (model.value instanceof Date) model.type = Enums.ValueType.Date
        }
        break

      case Enums.ValueType.Formula:
        if (
          typeof model.result === 'number' &&
          style &&
          utils.isDateFmt(style.numFmt)
        ) {
          model.result = utils.excelToDate(model.result, options.date1904)
        }
        if (model.shareType === 'shared') {
          if (model.ref) {
            // master
            options.formulae[model.si] = model.address
          } else {
            // slave
            model.sharedFormula = options.formulae[model.si]
            delete model.shareType
          }
          delete model.si
        }
        break

      default:
        break
    }

    // look for hyperlink
    const hyperlink = options.hyperlinkMap[model.address]
    if (hyperlink) {
      if (model.type === Enums.ValueType.Formula) {
        model.text = model.result
        model.result = undefined
      } else {
        model.text = model.value
        model.value = undefined
      }
      model.type = Enums.ValueType.Hyperlink
      model.hyperlink = hyperlink
    }

    const comment = options.commentsMap && options.commentsMap[model.address]
    if (comment) {
      model.comment = comment
    }
  }
}

module.exports = CellXform
