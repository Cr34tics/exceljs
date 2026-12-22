const colCache = require('../utils/col-cache')
const { slideFormula } = require('../utils/shared-formula')
const Range = require('./range')

// The cell that the formulas of a validation from a file are for. A formula such as
// B1>0 is relative to it, and all cells of the validation have the same object.
const origins = new WeakMap()

// The keys of a model that are ranges, because a range in a file can have too many
// cells for a key each. By model, as two worksheets can have the same one. The last
// one comes first, because it wins if they overlap.
const rangesOf = new WeakMap()

// The keys for one or more areas: A1:A5 and C1 for '$A$5:$A$1 c1', for example
const keysOf = (addresses) => {
  const areas = addresses.toUpperCase().match(/('[^']*'|[^\s,'])+/g) || []
  return areas.map((area) => {
    const { top, left, bottom, right } = new Range(area).model
    // without a sheet name
    return top && left ? new Range(top, left, bottom, right).shortRange : area
  })
}

class DataValidations {
  constructor(model) {
    this.model = model || {}
  }

  static setOrigin(validation, address) {
    origins.set(validation, address)
  }

  // the validation with the formulas that it has in another cell
  static moveTo(validation, address, origin = origins.get(validation)) {
    if (!origin || origin === address || !validation.formulae) return validation
    const formulae = validation.formulae.map((formula) =>
      typeof formula === 'string'
        ? slideFormula(formula, origin, address)
        : formula,
    )
    return formulae.some((formula, i) => formula !== validation.formulae[i])
      ? { ...validation, formulae }
      : validation
  }

  get _ranges() {
    if (!rangesOf.has(this.model)) {
      const keys = Object.keys(this.model).filter((key) => key.includes(':'))
      this._ranges = keys.map((key) => new Range(key)).reverse()
    }
    return rangesOf.get(this.model)
  }

  set _ranges(ranges) {
    rangesOf.set(this.model, ranges)
  }

  add(address, validation) {
    keysOf(address).forEach((key) => {
      this._takeOut(key)
      if (key.includes(':')) this._ranges.unshift(new Range(key))
      this.model[key] = validation
    })
    return validation
  }

  find(address) {
    const [key = ''] = keysOf(address)
    if (this.model[key] || !this._ranges.length) {
      return this.model[key]
    }
    const cell = colCache.decodeEx(key)
    const range = this._ranges.find((r) => r.containsEx(cell))
    return range && this.model[range.range]
  }

  remove(address) {
    keysOf(address).forEach((key) => {
      this._takeOut(key)
      delete this.model[key]
    })
  }

  // take a cell or range out of the model, which leaves the ranges around it
  _takeOut(key) {
    const hole = new Range(key)
    if (!hole.model.top || !hole.model.left) return

    if (hole.count > 1) {
      // its cells can have keys of their own
      const remove = (cell) => delete this.model[cell]
      if (hole.isBig) {
        Object.keys(this.model)
          .filter((cell) => hole.contains(cell))
          .forEach(remove)
      } else {
        hole.forEachAddress(remove)
      }
    }

    // ponytail: goes through all ranges for each change, half a second for 10,000
    // of them; an index by row would help if there are ever many more
    if (!this._ranges.some((range) => range.intersects(hole))) return
    this._ranges = this._ranges.flatMap((range) => {
      const validation = this.model[range.range]
      if (!validation || !range.intersects(hole)) return range
      delete this.model[range.range]
      const parts = range.without(hole)
      parts.forEach(({ shortRange, tl }) => {
        // a cell can have a validation of its own
        if (shortRange in this.model) return
        this.model[shortRange] = origins.has(validation)
          ? validation
          : DataValidations.moveTo(validation, tl, range.tl)
      })
      return parts.filter((part) => part.count > 1)
    })
  }
}

module.exports = DataValidations
