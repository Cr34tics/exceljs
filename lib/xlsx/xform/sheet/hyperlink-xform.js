const utils = require('../../../utils/utils')
const BaseXform = require('../base-xform')

class HyperlinkXform extends BaseXform {
  get tag() {
    return 'hyperlink'
  }

  render(xmlStream, model) {
    if (this.isInternalLink(model)) {
      xmlStream.leafNode('hyperlink', {
        ref: model.address,
        'r:id': model.rId,
        tooltip: utils.encodeEscapes(model.tooltip),
        location: model.target,
      })
    } else {
      xmlStream.leafNode('hyperlink', {
        ref: model.address,
        'r:id': model.rId,
        tooltip: utils.encodeEscapes(model.tooltip),
      })
    }
  }

  parseOpen(node) {
    if (node.name === 'hyperlink') {
      this.model = {
        address: node.attributes.ref,
        rId: node.attributes['r:id'],
        tooltip: utils.decodeEscapes(node.attributes.tooltip),
      }

      // This is an internal link
      if (node.attributes.location) {
        this.model.target = node.attributes.location
      }
      return true
    }
    return false
  }

  parseText() {}

  parseClose() {
    return false
  }

  isInternalLink(model) {
    // @example: Sheet2!D3 or #Sheet2!D3, return true
    // (not https://x.y/book.xlsx#Sheet2!D3: no sheet name has a : or a /)
    return (
      model.target &&
      /^(#[^!]+|[^!#:\\/?*[\]]+)![a-zA-Z]+\d+$/.test(model.target)
    )
  }
}

module.exports = HyperlinkXform
