class SharedStrings {
  constructor() {
    this._values = []
    this._totalRefs = 0
    this._hash = Object.create(null)
    this._richHash = Object.create(null)
  }

  get count() {
    return this._values.length
  }

  get values() {
    return this._values
  }

  get totalRefs() {
    return this._totalRefs
  }

  getString(index) {
    return this._values[index]
  }

  add(value) {
    // rich text is an object: go by its content
    const hash = value.richText ? this._richHash : this._hash
    const key = value.richText ? JSON.stringify(value) : value
    let index = hash[key]
    if (index === undefined) {
      index = hash[key] = this._values.length
      this._values.push(value)
    }
    this._totalRefs++
    return index
  }
}

module.exports = SharedStrings
