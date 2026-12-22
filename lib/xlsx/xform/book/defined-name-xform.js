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
  /^(?:(?:'(?:[^']|'')+'|[^\s'"()+*/^&=<>!,;%{}-]+)!)?\$?[A-Z]{0,3}\$?\d*(?::\$?[A-Z]{0,3}\$?\d*)?$/

function isValidRange(range) {
  try {
    colCache.decodeEx(range)
    return rangeRegex.test(range)
  } catch (err) {
    return false
  }
}

// Earlier versions wrote the print area '$A$1: B2' as 'S'!$$A$1:$ B2
function tidyReference(range) {
  const start = range.lastIndexOf('!') + 1
  const reference = range.slice(start).replace(/\s/g, '').replace(/\$+/g, '$')
  return range.slice(0, start).trim() + reference
}

function extractRanges(parsedText) {
  // split at the commas that aren't in quotes
  const ranges = (parsedText.match(/(?:'[^']*'|[^',])+/g) || [])
    .map(tidyReference)
    .filter((range) => !range.endsWith('#REF!'))
  return ranges.every(isValidRange) ? ranges : []
}

module.exports = DefinedNamesXform
