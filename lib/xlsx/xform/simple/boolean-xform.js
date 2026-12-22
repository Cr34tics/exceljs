const BaseXform = require('../base-xform')

class BooleanXform extends BaseXform {
  constructor(options) {
    super()

    this.tag = options.tag
    this.attr = options.attr
  }

  render(xmlStream, model) {
    if (model) {
      xmlStream.openNode(this.tag)
      xmlStream.closeNode()
    }
  }

  parseOpen(node) {
    if (node.name === this.tag) {
      // an xsd:boolean, true if left out
      const value = node.attributes[this.attr]
      this.model = value !== '0' && value !== 'false'
    }
  }

  parseText() {}

  parseClose() {
    return false
  }
}

module.exports = BooleanXform
