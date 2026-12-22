const utils = require('../../../utils/utils')
const BaseXform = require('../base-xform')

class TableColumnXform extends BaseXform {
  get tag() {
    return 'tableColumn'
  }

  prepare(model, options) {
    model.id = options.index + 1
  }

  render(xmlStream, model) {
    xmlStream.leafNode(this.tag, {
      id: model.id.toString(),
      name: utils.encodeEscapes(model.name),
      totalsRowLabel: utils.encodeEscapes(model.totalsRowLabel),
      totalsRowFunction: model.totalsRowFunction,
      dxfId: model.dxfId,
    })
    return true
  }

  parseOpen(node) {
    if (node.name === this.tag) {
      const { attributes } = node
      this.model = {
        name: utils.decodeEscapes(attributes.name),
        totalsRowLabel: utils.decodeEscapes(attributes.totalsRowLabel),
        totalsRowFunction: attributes.totalsRowFunction,
        dxfId: attributes.dxfId,
      }
      return true
    }
    return false
  }

  parseText() {}

  parseClose() {
    return false
  }
}

module.exports = TableColumnXform
