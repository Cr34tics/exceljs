// A WeakMap that also finds what belongs to an object by a proxy of the object
class HiddenMap {
  constructor() {
    this.key = Symbol('hidden')
    // for objects that can't have it as a property
    this.others = new WeakMap()
  }

  has(obj) {
    return this.get(obj) !== undefined
  }

  get(obj) {
    if (!obj || this.others.has(obj)) return this.others.get(obj)
    // (what inherits from the object has none of it)
    return Object.getOwnPropertyDescriptor(obj, this.key)?.value
  }

  set(obj, value) {
    try {
      Object.defineProperty(obj, this.key, { value, configurable: true })
    } catch {
      this.others.set(obj, value)
    }
  }
}

module.exports = HiddenMap
