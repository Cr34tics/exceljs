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
const xmlDecodeRegex = /[<>&'"\x7F\x00-\x08\x0B-\x0C\x0E-\x1F]/
// What would read as something else in the text of a string: a carriage return
// (as a line feed), and what looks like an escape, whose '_' is escaped
const ESCAPED = /\r|_(?=x[0-9A-F]{4}_)/gi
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
    return new Date(millisecondSinceEpoch)
  },
  // in a file they have no time zone, and all other dates here are UTC
  isoToDate(text) {
    return new Date(/T[\d:.]+$/.test(text) ? `${text}Z` : text)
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
  // The target of a relationship of the workbook, relative to xl/. Some
  // writers make it absolute: '/xl/worksheets/sheet1.xml'.
  relativeToXl(target) {
    return target.replace(/^(\s|\/xl\/)+/, '')
  },
  // The format's own escapes, _xHHHH_, which strings and text results have
  // besides those of XML. (Other control characters are left out, as in any
  // XML: see xmlEncode.)
  encodeEscapes(text) {
    return (
      text &&
      text
        .toString()
        .replace(ESCAPED, (char) => (char === '_' ? '_x005F_' : '_x000D_'))
    )
  },
  decodeEscapes(text) {
    return (
      text &&
      text.replace(/_x([0-9A-Fa-f]{4})_/g, ($0, $1) =>
        String.fromCharCode(parseInt($1, 16)),
      )
    )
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
  xmlEncodeAttribute(text) {
    // a parser would turn white space other than a space into one
    return utils
      .xmlEncode(text)
      .replace(/[\t\n\r]/g, (char) => `&#${char.charCodeAt(0)};`)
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
    }, {})
  },
}

module.exports = utils
