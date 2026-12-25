const _ = require('../utils/under-dash')
const colCache = require('../utils/col-cache')
const RangeSet = require('../utils/range-set')
const HiddenMap = require('../utils/hidden-map')
const { MAX_LENGTH, slideFormula } = require('../utils/shared-formula')
const Range = require('./range')

// What is known of a validation from a file:
// - area: the range around all of its cells. Its first cell is the origin: formulas
//   such as B1>0 are relative to it, and all the cells have the same object.
// - nBig: how many validations with a range that stays one, see Range.staysRange(),
//   there are in the file up to this one
// - file: { nBig }, how many there are in all of it
const sources = new HiddenMap()

// An object can also be read as a proxy, which is not the same one
const ids = new HiddenMap()
const idOf = (validation) => {
  if (validation && !ids.has(validation)) ids.set(validation, {})
  return ids.get(validation)
}

// What is known of a model, by model, as two worksheets can have the same one:
// - model: itself
// - origins: by key, the validations that a program has set and their origins. The origin
//   is undefined if the formulas are for the first cell of the key, as they read. With
//   nLater for what was a range in a model from a program, see sourceOf().
// - sources: those of its validations, by id, because a deep clone loses what is hidden
// - ranges: its keys that are ranges, because the ranges in a file can have too many cells
//   for a key each. The last one wins if they overlap.
const states = new HiddenMap()

// The keys for one or more areas: A1:A5 and C1 for '$A$5:$A$1 c1', for example
const keysOf = (addresses) => {
  const text = `${addresses}`.toUpperCase()
  // most often it is one cell
  if (/^[A-Z]+[1-9]\d{0,6}$/.test(text)) {
    return [colCache.decodeAddress(text).address]
  }
  const areas = text.match(/('[^']*'|[^\s,'])+/g) || []
  return areas.map((area) => {
    const { top, left, bottom, right } = new Range(area).model
    // without a sheet name
    if (top && left) return new Range(top, left, bottom, right).shortRange
    // A0 is taken as it reads, but A1:B has no last row
    if (!/^[A-Z]+\d+(:[A-Z]+\d+)?$/.test(area)) {
      throw new Error(`Invalid address: ${area}`)
    }
    return area
  })
}

// the same, or none if they are no addresses
const findKeysOf = (addresses) => {
  try {
    return keysOf(addresses)
  } catch {
    return []
  }
}

class DataValidations {
  constructor(model) {
    this.model = model || {}
    // about how many keys the model has
    this._nKeys = 0
    this.restore()
  }

  // Returns what is known of the model. This object also keeps it, so that a deep clone,
  // which has none of the hidden properties, can put it back.
  restore() {
    const { model } = this
    let state = states.get(model)
    if (!state) {
      if (this._state?.model === model) {
        state = this._state
        state.sources.forEach(({ validation, source }) => {
          sources.set(validation, source)
        })
      } else {
        state = { model, origins: new Map(), sources: new Map() }
        // (all the cells of a range have the same object)
        new Set(Object.values(model)).forEach((validation) => {
          DataValidations._keepSource(state, validation)
        })
      }
      states.set(model, state)
    }
    if (this._state !== state) this._state = state
    return state
  }

  static _keepSource(state, validation) {
    const source = sources.get(validation)
    if (source) state.sources.set(idOf(validation), { validation, source })
  }

  // a copy of a model, with what is known of its ranges and their formulas
  static copyOf(model) {
    // (all the cells of a range have the same object)
    const copies = new Map()
    const copyValidation = (validation) => {
      const id = idOf(validation)
      if (!copies.has(id)) {
        const copy = _.copy(validation)
        if (sources.has(validation)) sources.set(copy, sources.get(validation))
        copies.set(id, copy)
      }
      return copies.get(id)
    }
    const copy = { ...model }
    Object.keys(copy).forEach((key) => {
      copy[key] = copyValidation(copy[key])
    })
    const state = new DataValidations(copy).restore()
    states.get(model)?.origins.forEach(({ validation, ...own }, key) => {
      const other = copies.get(idOf(validation))
      if (other) state.origins.set(key, { ...own, validation: other })
    })
    state.ranges = states.get(model)?.ranges?.copy()
    return copy
  }

  static setSource(validation, source) {
    sources.set(validation, source)
  }

  // the origin of a key, and how many validations with a range that stays one follow it
  // in the file, which win where they overlap
  static sourceOf(model, key) {
    // a program can also have put another one, or one of another cell, in the model
    const own = states.get(model)?.origins.get(key)
    if (own && idOf(own.validation) === idOf(model[key])) {
      return { origin: own.origin, nLater: own.nLater || 0 }
    }
    const source = sources.get(model[key])
    return source?.area.containsEx(colCache.decodeAddress(key))
      ? { origin: source.area.tl, nLater: source.file.nBig - source.nBig }
      : { nLater: 0 }
  }

  // the validation with the formulas that it has in another cell than its origin
  static moveTo(validation, address, origin) {
    if (!origin || origin === address || !validation.formulae) return validation
    // Excel doesn't open a file with a longer one, and there can be thousands of cells
    if (validation.formulae.some((formula) => formula?.length > MAX_LENGTH)) {
      return validation
    }
    const formulae = validation.formulae.map((formula) =>
      typeof formula === 'string'
        ? slideFormula(formula, origin, address, true)
        : formula,
    )
    return formulae.some((formula, i) => formula !== validation.formulae[i])
      ? { ...validation, formulae }
      : validation
  }

  get _ranges() {
    const state = this.restore()
    if (!state.ranges) {
      const keys = Object.keys(this.model).filter((key) => key.includes(':'))
      state.ranges = new RangeSet(keys.map((key) => new Range(key)))
      // what is left of a range from a program gets other keys, which come last
      keys.forEach((key, i) => {
        const validation = this.model[key]
        const nLater = keys.length - 1 - i
        if (sources.has(validation)) return
        state.origins.set(key, { validation, nLater })
      })
    }
    return state.ranges
  }

  add(address, validation) {
    keysOf(address).forEach((key) => {
      const origin = this._originFor(key, validation)
      this._takeOut(key)
      if (key.includes(':')) this._ranges.add(new Range(key))
      this._set(key, validation, origin)
    })
    return validation
  }

  // A program can give the validation of a range, or a copy of it, to one of its
  // cells or to the next one. Then the range goes on there, and so do its formulas.
  // What it gives to a range is taken as it reads.
  _originFor(key, validation) {
    if (!this._ranges.size || key.includes(':')) return undefined
    const { row, col } = colCache.decodeEx(key)
    const cells = [
      { row, col },
      { row: row - 1, col },
      { row, col: col - 1 },
    ]
    const area = { top: row - 1, left: col - 1, bottom: row, right: col }
    const range = this._ranges
      .touching(area)
      .find(
        (r) =>
          cells.some((cell) => r.containsEx(cell)) &&
          _.isEqual(this.model[r.range], validation),
      )
    return (
      range &&
      (DataValidations.sourceOf(this.model, range.range).origin || range.tl)
    )
  }

  _set(key, validation, origin, nLater) {
    const state = this.restore()
    this.model[key] = validation
    DataValidations._keepSource(state, validation)
    if (DataValidations.sourceOf(this.model, key).origin !== origin) {
      state.origins.set(key, { validation, origin, nLater })
    }
    this._nKeys++
  }

  find(address) {
    const [key = ''] = findKeysOf(address)
    const own = this.model[key]
    if (!this._ranges.size) return own
    const range = this._ranges.find(colCache.decodeEx(key))
    return range && !this._wins(key, range.range)
      ? this.model[range.range]
      : own
  }

  // whether a cell keeps its own validation in a range that has another one
  _wins(key, range) {
    const { sourceOf } = DataValidations
    return (
      this.model[key] &&
      sourceOf(this.model, key).nLater <= sourceOf(this.model, range).nLater
    )
  }

  remove(address) {
    findKeysOf(address).forEach((key) => {
      this._takeOut(key)
      delete this.model[key]
    })
  }

  // take a cell or range out of the model, which leaves the ranges around it
  _takeOut(key) {
    if (!this._ranges.size && !key.includes(':')) return
    const hole = new Range(key)
    if (!hole.model.top || !hole.model.left) return

    // its cells can have keys of their own
    const remove = (cell) => delete this.model[cell]
    if (hole.count > Math.max(1, this._nKeys)) {
      const keys = Object.keys(this.model)
      this._nKeys = keys.length
      keys
        .filter(
          (cell) =>
            !cell.includes(':') &&
            hole.containsEx(colCache.decodeAddress(cell)),
        )
        .forEach(remove)
    } else if (hole.count > 1) {
      hole.forEachAddress(remove)
    }

    this._ranges.touching(hole).forEach((range) => {
      const validation = this.model[range.range]
      // two ranges can have become the same one, which is gone now
      if (!validation) {
        this._ranges.delete(range)
        return
      }
      const { origin = range.tl, nLater } = DataValidations.sourceOf(
        this.model,
        range.range,
      )
      const parts = range.without(hole)
      parts
        .flatMap((part) => (part.isSmall ? part.addresses : part.shortRange))
        .forEach((part) => {
          if (!this._wins(part, range.range)) {
            this._set(part, validation, origin, nLater)
          }
        })
      delete this.model[range.range]
      const big = parts.filter((part) => !part.isSmall)
      this._ranges.replace(range, big)
    })
  }
}

module.exports = DataValidations
