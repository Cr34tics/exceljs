const { toString, hasOwnProperty } = Object.prototype
const escapeHtmlRegex = /["&<>]/

// (Object.hasOwn(), Object.fromEntries(), at() and \p in a regular expression are too new
// for some browsers that the bundles are made for)
const hasOwn = (obj, key) => hasOwnProperty.call(obj, key)

// how many items setItem() has put in an array
const sizes = new WeakMap()

let nTags = 0

const _ = {
  each: function each(obj, cb) {
    if (obj) {
      if (Array.isArray(obj)) {
        obj.forEach(cb)
      } else {
        Object.keys(obj).forEach((key) => {
          cb(obj[key], key)
        })
      }
    }
  },

  some: function some(obj, cb) {
    if (obj) {
      if (Array.isArray(obj)) {
        return obj.some(cb)
      }
      return Object.keys(obj).some((key) => cb(obj[key], key))
    }
    return false
  },

  every: function every(obj, cb) {
    if (obj) {
      if (Array.isArray(obj)) {
        return obj.every(cb)
      }
      return Object.keys(obj).every((key) => cb(obj[key], key))
    }
    return true
  },

  map: function map(obj, cb) {
    if (obj) {
      if (Array.isArray(obj)) {
        return obj.map(cb)
      }
      return Object.keys(obj).map((key) => cb(obj[key], key))
    }
    return []
  },

  keyBy(a, p) {
    return a.reduce((o, v) => {
      o[v[p]] = v
      return o
    }, {})
  },

  // Calls back for the items of an array between two places, until the callback
  // returns true. forEach() takes a step for each place, but a small file can have an
  // array with a million places for two items, so this one jumps over long gaps. That
  // takes a step for each item, so it walks first, and further in a longer array.
  eachItem(items, callback, first = 0, last = Infinity) {
    const end = Math.min(items.length, last + 1)
    const maxEmpty = Math.max(100, items.length / 1000)
    let nEmpty = 0
    let keys
    let n = 0
    for (let i = first; i < end; i++) {
      if (items[i] !== undefined) {
        if (callback(items[i], i) === true) return true
        nEmpty = Math.max(0, nEmpty - 10)
      } else if (keys || ++nEmpty > maxEmpty) {
        keys ??= Object.keys(items)
        while (Number(keys[n]) <= i) n++
        if (n === keys.length) return false
        i = keys[n] - 1
      }
    }
    return false
  },

  // Puts an item in an array that can have long gaps. V8 copies all of a long array for
  // each item that comes 1,024 places or more behind the last one, unless the array gets
  // its new length first. That takes memory for each place, so it is only done for up to
  // 18 places for each item: with more of them, V8 keeps a table and copies nothing.
  setItem(items, index, item) {
    const size = (sizes.get(items) || 0) + 1
    sizes.set(items, size)
    const isFar = index > items.length && index < 18 * size
    // (a program can give a fraction, or a number as text)
    if (isFar && Number.isInteger(index)) items.length = index + 1
    items[index] = item
    return item
  },

  // Numbers an object, so that isSame() knows it: a proxy can give a new object at each read
  tag(obj) {
    nTags += 1
    return Object.defineProperty(obj, '_tag', { value: nTags })
  },

  isSame(a, b) {
    return a?._tag === b?._tag
  },

  isEqual: function isEqual(a, b) {
    if (a === b) return true
    const aType = typeof a
    const bType = typeof b
    const aArray = Array.isArray(a)
    const bArray = Array.isArray(b)
    let keys

    if (aType !== bType) {
      return false
    }
    switch (typeof a) {
      case 'object':
        if (aArray || bArray) {
          if (aArray && bArray) {
            return (
              a.length === b.length &&
              a.every((aValue, index) => {
                const bValue = b[index]
                return _.isEqual(aValue, bValue)
              })
            )
          }
          return false
        }

        if (a === null || b === null) {
          return a === b
        }

        // a date has no keys
        if (_.isDate(a) || _.isDate(b)) {
          return +a === +b
        }

        // Compare object keys and values
        keys = Object.keys(a)

        if (Object.keys(b).length !== keys.length) {
          return false
        }

        for (const key of keys) {
          if (!hasOwn(b, key)) {
            return false
          }
        }

        return _.every(a, (aValue, key) => {
          const bValue = b[key]
          return _.isEqual(aValue, bValue)
        })

      default:
        return a === b
    }
  },

  escapeHtml(html) {
    const regexResult = escapeHtmlRegex.exec(html)
    if (!regexResult) return html

    let result = ''
    let escape = ''
    let lastIndex = 0
    let i = regexResult.index
    for (; i < html.length; i++) {
      switch (html.charAt(i)) {
        case '"':
          escape = '&quot;'
          break
        case '&':
          escape = '&amp;'
          break
        case "'":
          escape = '&apos;'
          break
        case '<':
          escape = '&lt;'
          break
        case '>':
          escape = '&gt;'
          break
        default:
          continue
      }
      if (lastIndex !== i) result += html.substring(lastIndex, i)
      lastIndex = i + 1
      result += escape
    }
    if (lastIndex !== i) return result + html.substring(lastIndex, i)
    return result
  },

  strcmp(a, b) {
    if (a < b) return -1
    if (a > b) return 1
    return 0
  },

  isUndefined(val) {
    return toString.call(val) === '[object Undefined]'
  },

  isObject(val) {
    return toString.call(val) === '[object Object]'
  },

  // instanceof does not know a date from another realm, such as Jest's
  isDate(val) {
    return toString.call(val) === '[object Date]'
  },

  // obj[key], unless obj only inherits it, as {} inherits __proto__ and toString, or
  // it is the length of an array
  own(obj, key) {
    return Object.prototype.propertyIsEnumerable.call(obj, key)
      ? obj[key]
      : undefined
  },

  // whether an object inherits nothing of its own, as {} and one from JSON
  isPlain(val) {
    if (!_.isObject(val)) return false
    const proto = Object.getPrototypeOf(val)
    // (another realm has another Object.prototype)
    return !proto || hasOwn(proto, 'isPrototypeOf')
  },

  // A copy of the plain objects and lists in it, down to a depth. The other objects stay
  // the same ones, because a copy would lose what they inherit.
  copy(val, depth = Infinity) {
    if (!depth) return val
    const copyOf = (item) => _.copy(item, depth - 1)
    if (Array.isArray(val)) return val.map(copyOf)
    if (!_.isPlain(val)) return val
    const copy = { ...val }
    Object.keys(copy).forEach((key) => {
      copy[key] = copyOf(copy[key])
    })
    return copy
  },

  // A plain copy, also with what the object inherits, such as the getters of its class
  plainCopy(obj) {
    if (_.isPlain(obj)) return { ...obj }
    const copy = {}
    for (
      let level = obj;
      level && !hasOwn(level, 'isPrototypeOf');
      level = Object.getPrototypeOf(level)
    ) {
      Object.getOwnPropertyNames(level).forEach((key) => {
        const isMethod = typeof obj[key] === 'function'
        if (key !== '__proto__' && !isMethod) copy[key] = obj[key]
      })
    }
    return copy
  },

  deepMerge() {
    const target = arguments[0] || {}
    const { length } = arguments
    // eslint-disable-next-line one-var
    let src, clone, copyIsArray

    function assignValue(val, key) {
      // from JSON.parse(), and target[key] would be Object.prototype
      if (key === '__proto__') return
      src = target[key]
      copyIsArray = Array.isArray(val)
      if (_.isObject(val) || copyIsArray) {
        if (copyIsArray) {
          copyIsArray = false
          clone = src && Array.isArray(src) ? src : []
        } else {
          clone = src && _.isObject(src) ? src : {}
        }
        target[key] = _.deepMerge(clone, val)
      } else if (!_.isUndefined(val)) {
        target[key] = val
      }
    }

    for (let i = 0; i < length; i++) {
      _.each(arguments[i], assignValue)
    }
    return target
  },
}

module.exports = _
