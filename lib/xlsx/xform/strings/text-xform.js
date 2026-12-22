const utils = require('../../../utils/utils')
const BaseXform = require('../base-xform')

//   <t xml:space="preserve"> is </t>

class TextXform extends BaseXform {
  get tag() {
    return 't'
  }

  render(xmlStream, model) {
    xmlStream.openNode('t')
    if (/^\s|\n|\s$/.test(model)) {
      xmlStream.addAttribute('xml:space', 'preserve')
    }
    xmlStream.writeText(utils.encodeEscapes(model))
    xmlStream.closeNode()
  }

  get model() {
    return utils.decodeEscapes(this._text.join(''))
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

  parseClose(name) {
    // not the close of an element inside it, which the format doesn't have
    return name !== 't'
  }
}

module.exports = TextXform
