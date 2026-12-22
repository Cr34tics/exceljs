const BaseXform = require('../base-xform')

//   <t xml:space="preserve"> is </t>

// What would read as something else: a carriage return (as a line feed), and
// what looks like an escape, whose '_' is escaped (Excel takes lower-case ones
// too). Other control characters are left out, see xmlEncode.
const ESCAPED = /\r|_(?=x[0-9A-F]{4}_)/gi

class TextXform extends BaseXform {
  get tag() {
    return 't'
  }

  render(xmlStream, model) {
    xmlStream.openNode('t')
    if (/^\s|\n|\s$/.test(model)) {
      xmlStream.addAttribute('xml:space', 'preserve')
    }
    xmlStream.writeText(
      model
        .toString()
        .replace(ESCAPED, (char) => (char === '_' ? '_x005F_' : '_x000D_')),
    )
    xmlStream.closeNode()
  }

  get model() {
    return this._text
      .join('')
      .replace(/_x([0-9A-F]{4})_/g, ($0, $1) =>
        String.fromCharCode(parseInt($1, 16)),
      )
  }

  parseOpen(node) {
    switch (node.name) {
      case 't':
        this._text = []
        return true
      default:
        return false
    }
  }

  parseText(text) {
    this._text.push(text)
  }

  parseClose() {
    return false
  }
}

module.exports = TextXform
