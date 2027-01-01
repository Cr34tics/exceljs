/* eslint-disable max-classes-per-file */
const colCache = require('../utils/col-cache')
const _ = require('../utils/under-dash')
const Enums = require('./enums')
const Range = require('./range')
const HiddenMap = require('../utils/hidden-map')
const {
  slideFormula,
  setFormula,
  sourceOf,
  copyFormula,
  copyModel,
} = require('../utils/shared-formula')
const Note = require('./note')
// Cell requirements
//  Operate inside a worksheet
//  Store and retrieve a value with a range of types: text, number, date, hyperlink, reference, formula, etc.
//  Manage/use and manipulate cell format either as local to cell or inherited from column or row.

const rowOf = (address) => colCache.decodeAddress(address).row

// The model of what is in a cell. (A streaming writer only has the formulas of the rows that
// it has written, and a streaming reader has no other rows.)
const modelAt = (worksheet, address) => {
  try {
    const cell = worksheet.findCell?.(address)
    return cell?._value.model || worksheet._formulae?.[address]
  } catch {
    // (no address at all)
    return undefined
  }
}

// The first cells of the shared formulas in what a program has read, as they were then: it
// can put that into other cells, or back when the first cell has something else
const firstCells = new HiddenMap()
let isSaving = false
const keepFirst = (obj, { worksheet, _value: { model } }) => {
  const first =
    !isSaving &&
    model.sharedFormula &&
    !model.formula &&
    modelAt(worksheet, model.sharedFormula)
  if (first?.formula) firstCells.set(obj, first)
  return obj
}

// The formula that the cell of a model shares, for a copy of the model. That can be from
// another sheet: then the copy of the first cell has it, which would be at newFirst. The
// models are those of all the cells in a row that is copied.
const findSharedFormula = (model, worksheet, address, newFirst, models) => {
  if (firstCells.has(model)) return firstCells.get(model).formula
  const { address: oldAddress, sharedFormula } = model
  const there = modelAt(worksheet, sharedFormula) || {}
  const source = modelAt(worksheet, oldAddress) || {}
  if (source === model) return there.formula
  if (models && rowOf(sharedFormula) === rowOf(oldAddress)) {
    const first = models.find((other) => other.address === sharedFormula)
    if (first?.formula) return first.formula
  }
  const here = modelAt(worksheet, newFirst) || {}
  if (Range.from(here.ref)?.contains(address)) return here.formula
  const isThere =
    !there.ref ||
    source.sharedFormula === sharedFormula ||
    Range.from(there.ref)?.contains(oldAddress)
  return (isThere && there.formula) || here.formula
}

class Cell {
  constructor(row, column, address) {
    if (!row || !column) {
      throw new Error('A Cell needs a Row')
    }

    this._row = row
    this._column = column

    colCache.validateAddress(address)
    this._address = address

    // TODO: lazy evaluation of this._value
    this._value = Value.create(Cell.Types.Null, this)

    this.style = this._mergeStyle(row.style, column.style, {})

    this._mergeCount = 0
  }

  get worksheet() {
    return this._row.worksheet
  }

  get workbook() {
    return this._row.worksheet.workbook
  }

  // Read models for a save, which leaves what a program has read as it is
  static forSave(read) {
    isSaving = true
    try {
      return read()
    } finally {
      isSaving = false
    }
  }

  // help GC by removing cyclic (and other) references
  destroy() {
    delete this.style
    delete this._value
    delete this._row
    delete this._column
    delete this._address
  }

  // =========================================================================
  // Styles stuff
  get numFmt() {
    return this.style.numFmt
  }

  set numFmt(value) {
    this.style.numFmt = value
  }

  get font() {
    return this.style.font
  }

  set font(value) {
    this.style.font = value
  }

  get alignment() {
    return this.style.alignment
  }

  set alignment(value) {
    this.style.alignment = value
  }

  get border() {
    return this.style.border
  }

  set border(value) {
    this.style.border = value
  }

  get fill() {
    return this.style.fill
  }

  set fill(value) {
    this.style.fill = value
  }

  get protection() {
    return this.style.protection
  }

  set protection(value) {
    this.style.protection = value
  }

  _mergeStyle(rowStyle, colStyle, style) {
    const numFmt =
      (rowStyle && rowStyle.numFmt) || (colStyle && colStyle.numFmt)
    if (numFmt) style.numFmt = numFmt

    const font = (rowStyle && rowStyle.font) || (colStyle && colStyle.font)
    if (font) style.font = font

    const alignment =
      (rowStyle && rowStyle.alignment) || (colStyle && colStyle.alignment)
    if (alignment) style.alignment = alignment

    const border =
      (rowStyle && rowStyle.border) || (colStyle && colStyle.border)
    if (border) style.border = border

    const fill = (rowStyle && rowStyle.fill) || (colStyle && colStyle.fill)
    if (fill) style.fill = fill

    const protection =
      (rowStyle && rowStyle.protection) || (colStyle && colStyle.protection)
    if (protection) style.protection = protection

    return style
  }

  // =========================================================================
  // return the address for this cell
  get address() {
    return this._address
  }

  get row() {
    return this._row.number
  }

  get col() {
    return this._column.number
  }

  get $col$row() {
    return `$${this._column.letter}$${this.row}`
  }

  // =========================================================================
  // Value stuff

  get type() {
    return this._value.type
  }

  get effectiveType() {
    return this._value.effectiveType
  }

  toCsvString() {
    return this._value.toCsvString()
  }

  // =========================================================================
  // Merge stuff

  addMergeRef() {
    this._mergeCount++
  }

  releaseMergeRef() {
    this._mergeCount--
  }

  get isMerged() {
    return this._mergeCount > 0 || this.type === Cell.Types.Merge
  }

  merge(master, ignoreStyle) {
    this._setValue(Value.create(Cell.Types.Merge, this, master))
    if (!ignoreStyle) {
      this.style = master.style
    }
  }

  unmerge(ignoreStyle) {
    if (this.type === Cell.Types.Merge) {
      this._value.release()
      this._value = Value.create(Cell.Types.Null, this)
      if (!ignoreStyle) {
        this.style = this._mergeStyle(this._row.style, this._column.style, {})
      }
    }
  }

  isMergedTo(master) {
    if (this._value.type !== Cell.Types.Merge) return false
    return this._value.isMergedTo(master)
  }

  get master() {
    if (this.type === Cell.Types.Merge) {
      return this._value.master
    }
    return this // an unmerged cell is its own master
  }

  get isHyperlink() {
    return this._value.type === Cell.Types.Hyperlink
  }

  get hyperlink() {
    return this._value.hyperlink
  }

  // return the value
  get value() {
    const { value } = this._value
    return keepFirst(sourceOf(value) ? { ...value } : value, this)
  }

  // set the value - can be number, string or raw
  set value(v) {
    // special case - merge cells set their master's value
    if (this.type === Cell.Types.Merge) {
      this._value.master.value = v
      return
    }

    this._setValue(Value.create(Value.getType(v), this, v))
  }

  // For one that a splice has taken from the end of its row, see Row#cellCount
  _comeBack() {
    this._isRemoved = false
    this.worksheet?.getColumn(this.col)
    // (as a new cell)
    if (!Object.keys(this.style || {}).length) {
      this.style = this._mergeStyle(this._row.style, this._column.style, {})
    }
  }

  _setValue(value) {
    if (this._isRemoved) this._comeBack()
    const old = this._value
    old.release()
    this._value = value
    // what others that share the formula of this cell can follow
    let next = value
    const { worksheet, address } = this
    const { sharedFormula } = value.model
    if (sharedFormula && !value.model.formula) {
      const first = `${sharedFormula}`.replace(/\$/g, '').toUpperCase()
      const kept = worksheet && firstCells.get(value.model)
      if (kept && !modelAt(worksheet, first)?.formula) {
        setFormula(value.model, kept.formula, kept.address, address)
        value.model.sharedFormula = undefined
        next = undefined
      } else {
        value.model.sharedFormula = first
        // (a streaming writer doesn't know which cells share one)
        worksheet?._shareFormula?.(address, first)
      }
    }
    // (last, because it can also share the old formula of this cell)
    worksheet?._unshareFormula?.(address, old, next)
  }

  // Give cells that shared the formula of a first cell the text that it has there, or had
  // at their old address
  static ownFormulas(cells, formula, first, oldOf = ({ address }) => address) {
    cells.forEach((cell) => {
      // (a new object, because a program can have kept the old one)
      const model = { ...cell._value.model, sharedFormula: undefined }
      cell._value.model = setFormula(model, formula, first, oldOf(cell))
    })
  }

  // the formula that it shares, and the address of the cell that has it
  get _shared() {
    const { model } = this._value
    const { sharedFormula: first } = model
    const source = first && !model.formula && modelAt(this.worksheet, first)
    return source?.formula ? { formula: source.formula, first } : undefined
  }

  // What moves to or from a merged cell is the value of the first one, which can be at any
  // side of the cell that has the formula. So it gets the text.
  _ownFormula() {
    const { _shared } = this
    if (_shared) Cell.ownFormulas([this], _shared.formula, _shared.first)
  }

  // Take the formula of a cell whose value is here now: that of a link from a file
  // doesn't show it
  _takeFormula({ type, _value: { model } }) {
    const { sharedFormula, ref, shareType } = model
    const isLink = type === Cell.Types.Hyperlink && this.type === type
    if (!isLink || !(sharedFormula || model.formula)) return
    Object.assign(this._value.model, { sharedFormula, ref, shareType })
    copyFormula(this._value.model, model)
    this._setValue(this._value)
  }

  get note() {
    return this._comment && this._comment.note
  }

  set note(note) {
    this._comment =
      note === undefined || note === null ? undefined : new Note(note)
  }

  get text() {
    return this._value.toString()
  }

  get html() {
    return _.escapeHtml(this.text)
  }

  toString() {
    return this.text
  }

  _upgradeToHyperlink(hyperlink) {
    // if this cell is a string, turn it into a Hyperlink
    if (this.type === Cell.Types.String) {
      this._value = Value.create(Cell.Types.Hyperlink, this, {
        text: this._value.value,
        hyperlink,
      })
    }
  }

  // =========================================================================
  // Formula stuff
  get formula() {
    return this._value.formula
  }

  get result() {
    return this._value.result
  }

  get formulaType() {
    return this._value.formulaType
  }

  // =========================================================================
  // Name stuff
  get fullAddress() {
    const { worksheet } = this._row
    return {
      sheetName: worksheet.name,
      address: this.address,
      row: this.row,
      col: this.col,
    }
  }

  get name() {
    return this.names[0]
  }

  set name(value) {
    this.names = [value]
  }

  // (a streaming reader has no names, and no validations)
  get names() {
    return this.workbook.definedNames?.getNamesEx(this.fullAddress) || []
  }

  set names(value) {
    const { definedNames } = this.workbook
    definedNames.removeAllNames(this.fullAddress)
    value.forEach((name) => {
      definedNames.addEx(this.fullAddress, name)
    })
  }

  addName(name) {
    this.workbook.definedNames.addEx(this.fullAddress, name)
  }

  removeName(name) {
    this.workbook.definedNames.removeEx(this.fullAddress, name)
  }

  removeAllNames() {
    this.workbook.definedNames.removeAllNames(this.fullAddress)
  }

  // =========================================================================
  // Data Validation stuff
  get _dataValidations() {
    return this.worksheet.dataValidations
  }

  get dataValidation() {
    return this._dataValidations?.find(this.address)
  }

  set dataValidation(value) {
    this._dataValidations.add(this.address, value)
  }

  // =========================================================================
  // Model stuff

  get model() {
    const { model } = this._value
    model.style = this.style
    if (this._comment) {
      model.comment = this._comment.model
    } else if (model.comment) {
      model.comment = undefined
    }
    return keepFirst(model, this)
  }

  set model(value) {
    const { address = this.address } = value
    if (address === this.address) {
      this._setModel(Cell.copyOf(value, this.worksheet))
      return
    }
    const model = Cell.modelAt(value, this.worksheet, this.address)
    // (first, because others follow a formula that changes, but not one from elsewhere)
    this._setValue(Value.create(Cell.Types.Null, this))
    this._setModel(model)
  }

  // takes a model that is no other cell's
  _setModel(value) {
    const isMerged = value.type === Cell.Types.Merge
    const wasMerged = isMerged && this.master.address === value.master
    const next = Value.create(isMerged ? Cell.Types.Null : value.type, this)
    if (!isMerged) {
      value.address = this.address
      next.model = value
    }
    this._setValue(next)
    // (a streaming writer only has the merges of mergeCells())
    if (isMerged) this.worksheet._joinMerge?.(this, value.master, wasMerged)

    // (not a new property: a program can have sealed the cell)
    if (this._comment) this._comment = undefined
    if (value.comment) {
      switch (value.comment.type) {
        case 'note':
          this._comment = Note.fromModel(value.comment)
          break
      }
    }

    if (value.style) {
      this.style = value.style
    } else {
      this.style = {}
    }
  }

  // A copy of what a program has read from a cell, to put it back there. It keeps its formula
  // if the first cell of the shared one has got that of another cell since, or none. (With
  // the models of all the cells in its row.)
  static copyOf(model, worksheet, models) {
    const { address, sharedFormula } = model
    const here = modelAt(worksheet, address)
    const old = here !== model && firstCells.get(model)
    if (!old || model.formula) return copyModel(model)
    const first =
      models?.find((other) => other.address === sharedFormula) ||
      modelAt(worksheet, sharedFormula)
    const isEdited = !here?.formula && !firstCells.has(first)
    if (first?.formula && (isEdited || first.formula === old.formula)) {
      return { ...model }
    }
    const copy = { ...model, sharedFormula: undefined }
    return setFormula(copy, old.formula, old.address, address)
  }

  // A copy of a cell's model for another place, where a formula keeps its text. One that
  // it shares becomes its own, as either of the cells can move later. A merge doesn't
  // come along. (With the models of all the cells in its row.)
  static modelAt(model, worksheet, address, models) {
    const moved = copyModel(model, { address })
    if (model.type === Cell.Types.Merge) {
      return { ...moved, type: Cell.Types.Null, master: undefined }
    }
    const { ref, sharedFormula } = model
    const slide = (text) => slideFormula(text, model.address, address)
    if (ref) {
      moved.ref = slide(ref)
      // (of an array formula, only the size counts)
      const isArray = model.shareType === 'array'
      if (moved.ref === '#REF!') moved.ref = isArray ? ref : address
    }
    if (sharedFormula && !model.formula) {
      const first = slide(sharedFormula)
      const args = [model, worksheet, address, first, models]
      const formula = findSharedFormula(...args)
      if (formula) {
        setFormula(moved, formula, sharedFormula, model.address)
        firstCells.set(moved, { formula, address: sharedFormula })
        moved.sharedFormula = undefined
      } else if (first !== '#REF!') {
        // (the first cell can be copied later)
        moved.sharedFormula = first
      }
    }
    return moved
  }
}
Cell.Types = Enums.ValueType

// =============================================================================
// Internal Value Types

class NullValue {
  constructor(cell) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Null,
    }
  }

  get value() {
    return null
  }

  set value(value) {
    // nothing to do
  }

  get type() {
    return Cell.Types.Null
  }

  get effectiveType() {
    return Cell.Types.Null
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return ''
  }

  release() {}

  toString() {
    return ''
  }
}

class NumberValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Number,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.Number
  }

  get effectiveType() {
    return Cell.Types.Number
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.value.toString()
  }

  release() {}

  toString() {
    return this.model.value.toString()
  }
}

class StringValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.String,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.String
  }

  get effectiveType() {
    return Cell.Types.String
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return `"${this.model.value.replace(/"/g, '""')}"`
  }

  release() {}

  toString() {
    return this.model.value
  }
}

class RichTextValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.RichText,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  toString() {
    return this.model.value.richText.map((t) => t.text).join('')
  }

  get type() {
    return Cell.Types.RichText
  }

  get effectiveType() {
    return Cell.Types.RichText
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return `"${this.text.replace(/"/g, '""')}"`
  }

  release() {}
}

class DateValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Date,
      // (one from another realm is no Date for the rest of the code)
      value: value instanceof Date ? value : new Date(value),
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.Date
  }

  get effectiveType() {
    return Cell.Types.Date
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.value.toISOString()
  }

  release() {}

  toString() {
    return this.model.value.toString()
  }
}

class HyperlinkValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Hyperlink,
      text: value ? value.text : undefined,
      hyperlink: value ? value.hyperlink : undefined,
    }
    if (value && value.tooltip) {
      this.model.tooltip = value.tooltip
    }
  }

  get value() {
    const v = {
      text: this.model.text,
      hyperlink: this.model.hyperlink,
    }
    if (this.model.tooltip) {
      v.tooltip = this.model.tooltip
    }
    return v
  }

  set value(value) {
    this.model = {
      text: value.text,
      hyperlink: value.hyperlink,
    }
    if (value.tooltip) {
      this.model.tooltip = value.tooltip
    }
  }

  get text() {
    return this.model.text
  }

  set text(value) {
    this.model.text = value
  }

  /*
  get tooltip() {
    return this.model.tooltip;
  }

  set tooltip(value) {
    this.model.tooltip = value;
  } */

  get hyperlink() {
    return this.model.hyperlink
  }

  set hyperlink(value) {
    this.model.hyperlink = value
  }

  get type() {
    return Cell.Types.Hyperlink
  }

  get effectiveType() {
    return Cell.Types.Hyperlink
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.hyperlink
  }

  release() {}

  toString() {
    // load() gives a link the value of its cell for a text
    const { text } = this.model
    if (text && text.richText) {
      return text.richText.map((run) => run.text).join('')
    }
    return `${text?.error ?? text ?? ''}`
  }
}

class MergeValue {
  constructor(cell, master) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Merge,
      master: master ? master.address : undefined,
    }
    this._master = master
    if (master) {
      master.addMergeRef()
    }
  }

  get value() {
    return this._master.value
  }

  set value(value) {
    if (value instanceof Cell) {
      if (this._master) {
        this._master.releaseMergeRef()
      }
      value.addMergeRef()
      this._master = value
    } else {
      this._master.value = value
    }
  }

  isMergedTo(master) {
    return master === this._master
  }

  get master() {
    return this._master
  }

  get type() {
    return Cell.Types.Merge
  }

  get effectiveType() {
    return this._master.effectiveType
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return ''
  }

  release() {
    this._master.releaseMergeRef()
  }

  toString() {
    return this.value.toString()
  }
}

class FormulaValue {
  constructor(cell, value) {
    this.cell = cell

    this.model = {
      address: cell.address,
      type: Cell.Types.Formula,
      shareType: value ? value.shareType : undefined,
      ref: value ? value.ref : undefined,
      formula: undefined,
      sharedFormula: value ? value.sharedFormula : undefined,
      result: value ? value.result : undefined,
    }
    if (value) copyFormula(this.model, value)
    if (firstCells.has(value)) firstCells.set(this.model, firstCells.get(value))
  }

  _copyModel(model) {
    const copy = {}
    const cp = (name) => {
      const value = model[name]
      if (value !== undefined && value !== null) {
        copy[name] = value
      }
    }
    if (sourceOf(model)) copyFormula(copy, model)
    else cp('formula')
    cp('result')
    cp('ref')
    cp('shareType')
    cp('sharedFormula')
    return copy
  }

  get value() {
    return this._copyModel(this.model)
  }

  set value(value) {
    this.model = this._copyModel(value)
  }

  validate(value) {
    switch (Value.getType(value)) {
      case Cell.Types.Null:
      case Cell.Types.String:
      case Cell.Types.Number:
      case Cell.Types.Date:
        break
      case Cell.Types.Hyperlink:
      case Cell.Types.Formula:
      default:
        throw new Error('Cannot process that type of result value')
    }
  }

  get formula() {
    return this.model.formula || this._getTranslatedFormula()
  }

  set formula(value) {
    this.model.formula = value
  }

  get formulaType() {
    if (this.model.formula) {
      return Enums.FormulaType.Master
    }
    if (this.model.sharedFormula) {
      return Enums.FormulaType.Shared
    }
    return Enums.FormulaType.None
  }

  get result() {
    return this.model.result
  }

  set result(value) {
    this.model.result = value
  }

  get type() {
    return Cell.Types.Formula
  }

  get effectiveType() {
    const v = this.model.result
    if (v === null || v === undefined) {
      return Enums.ValueType.Null
    }
    if (v instanceof String || typeof v === 'string') {
      return Enums.ValueType.String
    }
    if (typeof v === 'number') {
      return Enums.ValueType.Number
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
    if (typeof v === 'boolean') {
      return Enums.ValueType.Boolean
    }
    if (v.error) {
      return Enums.ValueType.Error
    }

    return Enums.ValueType.Null
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  _getTranslatedFormula() {
    // find the cell with the formula, but don't follow a circle forever
    const seen = new Set()
    let { address, model } = this
    while (model && !model.formula && model.sharedFormula) {
      if (seen.has(address)) return undefined
      seen.add(address)
      address = model.sharedFormula
      model = modelAt(this.cell.worksheet, address)
    }
    return model?.formula
      ? slideFormula(model.formula, address, this.model.address)
      : undefined
  }

  toCsvString() {
    return `${this.model.result || ''}`
  }

  release() {}

  toString() {
    return this.model.result ? this.model.result.toString() : ''
  }
}

class SharedStringValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.SharedString,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.SharedString
  }

  get effectiveType() {
    return Cell.Types.SharedString
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.value.toString()
  }

  release() {}

  toString() {
    return this.model.value.toString()
  }
}

class BooleanValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Boolean,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.Boolean
  }

  get effectiveType() {
    return Cell.Types.Boolean
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.value ? '1' : '0'
  }

  release() {}

  toString() {
    return this.model.value.toString()
  }
}

class ErrorValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.Error,
      value,
    }
  }

  get value() {
    return this.model.value
  }

  set value(value) {
    this.model.value = value
  }

  get type() {
    return Cell.Types.Error
  }

  get effectiveType() {
    return Cell.Types.Error
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.toString()
  }

  release() {}

  toString() {
    return this.model.value.error.toString()
  }
}

class JSONValue {
  constructor(cell, value) {
    this.model = {
      address: cell.address,
      type: Cell.Types.String,
      value: JSON.stringify(value),
      rawValue: value,
    }
  }

  get value() {
    return this.model.rawValue
  }

  set value(value) {
    this.model.rawValue = value
    this.model.value = JSON.stringify(value)
  }

  get type() {
    return Cell.Types.String
  }

  get effectiveType() {
    return Cell.Types.String
  }

  get address() {
    return this.model.address
  }

  set address(value) {
    this.model.address = value
  }

  toCsvString() {
    return this.model.value
  }

  release() {}

  toString() {
    return this.model.value
  }
}

// Value is a place to hold common static Value type functions
const Value = {
  getType(value) {
    if (value === null || value === undefined) {
      return Cell.Types.Null
    }
    if (value instanceof String || typeof value === 'string') {
      return Cell.Types.String
    }
    if (typeof value === 'number') {
      return Cell.Types.Number
    }
    if (typeof value === 'boolean') {
      return Cell.Types.Boolean
    }
    if (_.isDate(value)) {
      return Cell.Types.Date
    }
    if (value.text && value.hyperlink) {
      return Cell.Types.Hyperlink
    }
    if (sourceOf(value) || value.formula || value.sharedFormula) {
      return Cell.Types.Formula
    }
    if (value.richText) {
      return Cell.Types.RichText
    }
    if (value.sharedString) {
      return Cell.Types.SharedString
    }
    if (value.error) {
      return Cell.Types.Error
    }
    // (a link without a text, or with 0)
    if (value.hyperlink) {
      return Cell.Types.Hyperlink
    }
    return Cell.Types.JSON
  },

  // map valueType to constructor
  types: [
    { t: Cell.Types.Null, f: NullValue },
    { t: Cell.Types.Number, f: NumberValue },
    { t: Cell.Types.String, f: StringValue },
    { t: Cell.Types.Date, f: DateValue },
    { t: Cell.Types.Hyperlink, f: HyperlinkValue },
    { t: Cell.Types.Formula, f: FormulaValue },
    { t: Cell.Types.Merge, f: MergeValue },
    { t: Cell.Types.JSON, f: JSONValue },
    { t: Cell.Types.SharedString, f: SharedStringValue },
    { t: Cell.Types.RichText, f: RichTextValue },
    { t: Cell.Types.Boolean, f: BooleanValue },
    { t: Cell.Types.Error, f: ErrorValue },
  ].reduce((p, t) => {
    p[t.t] = t.f
    return p
  }, Object.create(null)),

  create(type, cell, value) {
    const T = this.types[type]
    if (!T) {
      throw new Error(`Could not create Value of type ${type}`)
    }
    return new T(cell, value)
  },
}

module.exports = Cell
