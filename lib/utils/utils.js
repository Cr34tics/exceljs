const fs = require('fs')

// useful stuff
const inherits = function (cls, superCtor, statics, prototype) {
  cls.super_ = superCtor

  if (!prototype) {
    prototype = statics
    statics = null
  }

  if (statics) {
    Object.keys(statics).forEach((i) => {
      Object.defineProperty(cls, i, Object.getOwnPropertyDescriptor(statics, i))
    })
  }

  const properties = {
    constructor: {
      value: cls,
      enumerable: false,
      writable: false,
      configurable: true,
    },
  }
  if (prototype) {
    Object.keys(prototype).forEach((i) => {
      properties[i] = Object.getOwnPropertyDescriptor(prototype, i)
    })
  }

  cls.prototype = Object.create(superCtor.prototype, properties)
}

// eslint-disable-next-line no-control-regex
const xmlDecodeRegex = /[<>&'"\x7F\x00-\x08\x0B-\x0C\x0E-\x1F\uFFFE\uFFFF]/
const utils = {
  nop() {},
  promiseImmediate(value) {
    return new Promise((resolve) => {
      if (global.setImmediate) {
        setImmediate(() => {
          resolve(value)
        })
      } else {
        // poorman's setImmediate - must wait at least 1ms
        setTimeout(() => {
          resolve(value)
        }, 1)
      }
    })
  },
  inherits,
  dateToExcel(d, date1904) {
    return 25569 + d.getTime() / (24 * 3600 * 1000) - (date1904 ? 1462 : 0)
  },
  excelToDate(v, date1904) {
    const millisecondSinceEpoch = Math.round(
      (v - 25569 + (date1904 ? 1462 : 0)) * 24 * 3600 * 1000,
    )
    const date = new Date(millisecondSinceEpoch)
    // a number that is too large for a date stays a number
    return Number.isNaN(date.getTime()) ? v : date
  },
  // in a file they have no time zone, and all other dates here are UTC
  isoToDate(text) {
    const iso = text.trim()
    // (a time alone is a part of a day, as it is in the number of a cell)
    const [, time] = /^T?(\d\d:[\d:.]+)Z?$/.exec(iso) || []
    if (time) return new Date(`1970-01-01T${time}Z`) / (24 * 3600 * 1000)
    return new Date(/T[\d:.]+$/.test(iso) ? `${iso}Z` : iso)
  },
  parsePath(filepath) {
    const last = filepath.lastIndexOf('/')
    return {
      path: filepath.substring(0, last),
      name: filepath.substring(last + 1),
    }
  },
  getRelsPath(filepath) {
    const path = utils.parsePath(filepath)
    return `${path.path}/_rels/${path.name}.rels`
  },
  xmlEncode(text) {
    const regexResult = xmlDecodeRegex.exec(text)
    if (!regexResult) return text

    let result = ''
    let escape = ''
    let lastIndex = 0
    let i = regexResult.index
    for (; i < text.length; i++) {
      const charCode = text.charCodeAt(i)
      switch (charCode) {
        case 34: // "
          escape = '&quot;'
          break
        case 38: // &
          escape = '&amp;'
          break
        case 39: // '
          escape = '&apos;'
          break
        case 60: // <
          escape = '&lt;'
          break
        case 62: // >
          escape = '&gt;'
          break
        case 127:
        case 0xfffe:
        case 0xffff:
          escape = ''
          break
        default: {
          if (
            charCode <= 31 &&
            (charCode <= 8 || (charCode >= 11 && charCode !== 13))
          ) {
            escape = ''
            break
          }
          continue
        }
      }
      if (lastIndex !== i) result += text.substring(lastIndex, i)
      lastIndex = i + 1
      if (escape) result += escape
    }
    if (lastIndex !== i) return result + text.substring(lastIndex, i)
    return result
  },
  xmlDecode(text) {
    return text.replace(/&([a-z]*);/g, (c) => {
      switch (c) {
        case '&lt;':
          return '<'
        case '&gt;':
          return '>'
        case '&amp;':
          return '&'
        case '&apos;':
          return "'"
        case '&quot;':
          return '"'
        default:
          return c
      }
    })
  },
  checkWritable(stream) {
    // pipe() and finished() take a stream that has ended for one that works
    if (stream.writableEnded || stream.destroyed) {
      throw new Error('Cannot write to a stream that has ended or is destroyed')
    }
  },
  imageExtension(extension) {
    // it becomes part of a path in the zip and of the XML, which has one type for
    // png and PNG
    const result = `${extension}`.replace(/^\.+/, '').toLowerCase()
    if (!extension || !/^[\w.+-]+$/.test(result)) {
      throw new Error(`Invalid image extension: ${extension}`)
    }
    return result
  },
  // The path of a part in a file or a relationship. It is the same part in capital and in
  // small letters, and some programs write backslashes.
  partName(path) {
    return path?.replace(/\\/g, '/').toLowerCase()
  },
  // "Strict Open XML" files have other names for the same namespaces and
  // relationships
  fromStrict(text) {
    return text?.replace(
      /http:\/\/purl\.oclc\.org\/ooxml\/(\w+)\//g,
      'http://schemas.openxmlformats.org/$1/2006/',
    )
  },
  // a height or width that can be written: 0 is one, but not Infinity
  isSize(value) {
    return Number.isFinite(parseFloat(value))
  },
  validInt(value) {
    const i = parseInt(value, 10)
    return !Number.isNaN(i) ? i : 0
  },

  isDateFmt(fmt) {
    if (!fmt) {
      return false
    }
    // Excel allows at most 255 characters. The rest of a longer format isn't
    // read, because that would be done again for each cell that has it.
    fmt = fmt.slice(0, 255)

    // must remove all chars inside quotes and [], or after a backslash
    fmt = fmt.replace(/\[[^\]]*]?|"[^"]*"|\\./g, '')
    // then check for date formatting chars
    // (not the one after _ or *, nor those after a quote without an end)
    const result = fmt.replace(/[_*].|"[^]*/g, '').match(/[ymdhMsb]+/) !== null
    return result
  },

  fs: {
    exists(path) {
      return new Promise((resolve) => {
        fs.access(path, fs.constants.F_OK, (err) => {
          resolve(!err)
        })
      })
    },
  },

  toIsoDateString(dt) {
    return dt.toIsoString().subsstr(0, 10)
  },

  parseBoolean(value) {
    return value === true || value === 'true' || value === 1 || value === '1'
  },

  *range(start, stop, step = 1) {
    const compareOrder = step > 0 ? (a, b) => a < b : (a, b) => a > b
    for (let value = start; compareOrder(value, stop); value += step) {
      yield value
    }
  },

  toSortedArray(values) {
    const result = Array.from(values)

    // Note: per default, `Array.prototype.sort()` converts values
    // to strings when comparing. Here, if we have numbers, we use
    // numeric sort.
    if (result.every((item) => Number.isFinite(item))) {
      const compareNumbers = (a, b) => a - b
      return result.sort(compareNumbers)
    }

    return result.sort()
  },

  objectFromProps(props, value = null) {
    // *Note*: Using `reduce` as `Object.fromEntries` requires Node 12+;
    // ExcelJs is >=8.3.0 (as of 2023-10-08).
    // return Object.fromEntries(props.map(property => [property, value]));
    return props.reduce((result, property) => {
      result[property] = value
      return result
    }, Object.create(null))
  },
}

module.exports = utils
