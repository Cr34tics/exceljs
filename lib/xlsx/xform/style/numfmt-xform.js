const _ = require('../../../utils/under-dash')
const defaultNumFormats = require('../../defaultnumformats')

const BaseXform = require('../base-xform')

function hashDefaultFormats() {
  const hash = {}
  _.each(defaultNumFormats, (dnf, id) => {
    if (dnf.f) {
      hash[dnf.f] = parseInt(id, 10)
    }
    // at some point, add the other cultures here...
  })
  return hash
}
const defaultFmtHash = hashDefaultFormats()

// Excel and LibreOffice also put a backslash before characters that mean the
// same without one. Drops those backslashes, so that a date reads as yyyy-mm-dd.
// After an E, + and - would make an exponent.
function dropNeedlessBackslashes(formatCode) {
  return formatCode.replace(/\[[^\]]*]?|"[^"]*"|e\\.|\\(.)/gi, (match, char) =>
    char && ' -+():'.includes(char) ? char : match,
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
  return defaultNumFormats[numFmtId] && defaultNumFormats[numFmtId].f
}

module.exports = NumFmtXform
