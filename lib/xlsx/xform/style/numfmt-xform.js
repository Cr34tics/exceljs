const _ = require('../../../utils/under-dash')
const defaultNumFormats = require('../../defaultnumformats')

const BaseXform = require('../base-xform')

function hashDefaultFormats() {
  const hash = Object.create(null)
  _.each(defaultNumFormats, (dnf, id) => {
    if (dnf.f) {
      hash[dnf.f] = parseInt(id, 10)
    }
    // at some point, add the other cultures here...
  })
  return hash
}
const defaultFmtHash = hashDefaultFormats()

// The East Asian and Thai formats differ by language, which a file doesn't give.
// These are the plain ones that LibreOffice takes for them.
const plainIds = {
  ...{ 59: 1, 60: 2, 61: 3, 62: 4, 67: 9, 68: 10, 69: 12, 70: 13, 71: 14 },
  ...{ 72: 14, 73: 15, 74: 16, 75: 17, 76: 20, 77: 21, 78: 22 },
  ...{ 79: 45, 80: 46, 81: 47 },
}
for (let id = 27; id <= 58; id++) {
  if (id >= 32 && id <= 35) plainIds[id] = 21
  else if (id <= 36 || id >= 50) plainIds[id] = 14
}

// Excel and LibreOffice also put a backslash before characters that mean the
// same without one. Drops those backslashes, so that dates read as yyyy-mm-dd
// and dd.mm.yyyy:
// - before a space and -+(): but not before a + or - after an E, which would
//   make an exponent, and not between a bare - and another, because LibreOffice
//   takes bare - right after a decimal point for decimal places: 0.--- has
//   three of them, 0.--\- has two
// - before a point or a comma after a date code: d, m, y, aaa (a weekday), g or
//   e (an era and its year), but not after AM/PM or if an s follows, because
//   LibreOffice takes the point in mm.ss for a decimal point
// _ and * take the next character, even a backslash or a letter: 0_\- shows a -
// With a fraction, drops only those of single spaces after a number, as in
// #\ ?/?\ "in", because LibreOffice shows 5.5 as 5-1/2 with #\-?/?, but as -11/2
// with #-?/?
function dropNeedlessBackslashes(formatCode = '') {
  const text = /\[[^\]]*]?|"[^"]*"?|[_*].|\\./g
  if (/[#?0]\//.test(formatCode.replace(text, ' '))) {
    return formatCode.replace(
      /\[[^\]]*]?|"[^"]*"?|[_*].|([#?\d])\\ (?!\\)|\\./g,
      (match, digit) => (digit ? `${digit} ` : match),
    )
  }
  return formatCode.replace(
    /\[[^\]]*]?|"[^"]*"?|[_*].|am\/pm|e\\[-+]|-\\-|(aaa|[degmy])\\([.,])(?!s)|\\(.)/gi,
    (match, letter, sign, char) => {
      if (letter) return letter + sign
      return char && ' -+():'.includes(char) ? char : match
    },
  )
}

// NumFmt encapsulates translation between number format and xlsx
class NumFmtXform extends BaseXform {
  constructor(id, formatCode) {
    super()

    this.id = id
    this.formatCode = formatCode
  }

  get tag() {
    return 'numFmt'
  }

  render(xmlStream, model) {
    xmlStream.leafNode('numFmt', {
      numFmtId: model.id,
      formatCode: model.formatCode,
    })
  }

  parseOpen(node) {
    switch (node.name) {
      case 'numFmt':
        this.model = {
          id: parseInt(node.attributes.numFmtId, 10),
          formatCode: dropNeedlessBackslashes(node.attributes.formatCode),
        }
        return true
      default:
        return false
    }
  }

  parseText() {}

  parseClose() {
    return false
  }
}

NumFmtXform.getDefaultFmtId = function getDefaultFmtId(formatCode) {
  return defaultFmtHash[formatCode]
}

NumFmtXform.getDefaultFmtCode = function getDefaultFmtCode(numFmtId) {
  const format = defaultNumFormats[plainIds[numFmtId] ?? numFmtId]
  // (a currency only to read: Excel shows its own one for these ids)
  return format?.f ?? format?.['en-us']
}

module.exports = NumFmtXform
