const colCache = require('../utils/col-cache')
const Range = require('./range')

// The keys of a model that are ranges, because a range in a file can have too many
// cells for a key each. By model, as two worksheets can have the same one.
const rangesOf = new WeakMap()

class DataValidations {
  constructor(model) {
    this.model = model || {}
  }

  get _ranges() {
    if (!rangesOf.has(this.model)) {
      const keys = Object.keys(this.model).filter((key) => key.includes(':'))
      this._ranges = keys.map((key) => new Range(key))
    }
    return rangesOf.get(this.model)
  }

  set _ranges(ranges) {
    rangesOf.set(this.model, ranges)
  }

  add(address, validation) {
    this._takeOut(address)
    return (this.model[address] = validation)
  }

  find(address) {
    if (this.model[address] || !this._ranges.length) {
      return this.model[address]
    }
    const cell = colCache.decodeEx(address)
    const range = this._ranges.find((r) => r.containsEx(cell))
    return range && this.model[range.range]
  }

  remove(address) {
    this._takeOut(address)
    this.model[address] = undefined
  }

  // take a cell out of the range that it is in, which leaves the ranges around it
  _takeOut(address) {
    if (!this._ranges.length) return
    const cell = colCache.decodeEx(address)
    this._ranges = this._ranges.flatMap((range) => {
      const validation = this.model[range.range]
      if (!validation || !range.containsEx(cell)) return range
      delete this.model[range.range]
      return range.without(cell).map((part) => {
        this.model[part.shortRange] = validation
        return part
      })
    })
  }
}

module.exports = DataValidations
