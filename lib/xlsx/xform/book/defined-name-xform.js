const BaseXform = require('../base-xform')
const colCache = require('../../../utils/col-cache')

class DefinedNamesXform extends BaseXform {
  render(xmlStream, model) {
    // <definedNames>
    //   <definedName name="name">name.ranges.join(',')</definedName>
    //   <definedName name="_xlnm.Print_Area" localSheetId="0">name.ranges.join(',')</definedName>
    // </definedNames>
    xmlStream.openNode('definedName', {
      name: model.name,
      localSheetId: model.localSheetId,
    })
    xmlStream.writeText(model.ranges.join(','))
    xmlStream.closeNode()
  }

  parseOpen(node) {
    switch (node.name) {
      case 'definedName':
        this._parsedName = node.attributes.name
        this._parsedLocalSheetId = node.attributes.localSheetId
        this._parsedText = []
        return true
      default:
        return false
    }
  }

  parseText(text) {
    this._parsedText.push(text)
  }

  parseClose() {
    this.model = {
      name: this._parsedName,
      ranges: extractRanges(this._parsedText.join('')),
    }
    if (this._parsedLocalSheetId !== undefined) {
      this.model.localSheetId = parseInt(this._parsedLocalSheetId, 10)
    }
    return false
  }
}

// Cells, whole rows or whole columns, but no formula that starts with them
const rangeRegex =
  /^(?:(?:'(?:[^']|'')+'|[^\s'"()+*/^&=<>!,;%{}-]+)!)?\$?(?:[A-Z]{1,3}(?:\$?\d+)?|\d+)(?::\$?(?:[A-Z]{1,3}(?:\$?\d+)?|\d+))?$/

function isValidRange(range) {
  try {
    colCache.decodeEx(range)
    return rangeRegex.test(range)
  } catch (err) {
    return false
  }
}

// Cells that Excel removed, or on a sheet that is called Bob's: earlier versions
// wrote them as 'Bob's'!$A$1
const lostRegex = /#REF!$|^!|^'[^']*'[^!']/

// Earlier versions wrote the print area '$A$1: b2' as 'S'!$$A$1:$ b2, and the
// title 'A' as 'S'!$A:$undefined
function tidyReference(range) {
  // the sheet can be there twice: S!$A$1:S!$B$2
  range = range
    .trim()
    .replace(/^((?:'(?:[^']|'')+'|[^\s'!:]+)!)([^!:]+):\1/, '$1$2:')
  const start = range.lastIndexOf('!') + 1
  const reference = range
    .slice(start)
    .replace(/\s/g, '')
    .replace(/^(.+):\$undefined$/, '$1:$1')
    .replace(/\$+([a-z]*)/gi, (match, letters) => `$${letters.toUpperCase()}`)
  return range.slice(0, start) + reference
}

function extractRanges(parsedText) {
  // split at the commas that aren't in quotes
  const ranges = (parsedText.match(/(?:'[^']*'|[^',])+/g) || [])
    .map(tidyReference)
    .filter((range) => !lostRegex.test(range))
  // (a small file can repeat one a million times)
  return [...new Set(ranges)].every(isValidRange) ? ranges : []
}

module.exports = DefinedNamesXform
