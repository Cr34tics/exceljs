const _ = require('../../../utils/under-dash')
const BaseXform = require('../base-xform')

class PageMarginsXform extends BaseXform {
  get tag() {
    return 'pageMargins'
  }

  render(xmlStream, model) {
    if (model && _.some(model, (value) => value !== undefined)) {
      // (the format requires all six)
      xmlStream.leafNode(this.tag, {
        left: model.left ?? 0.7,
        right: model.right ?? 0.7,
        top: model.top ?? 0.75,
        bottom: model.bottom ?? 0.75,
        header: model.header ?? 0.3,
        footer: model.footer ?? 0.3,
      })
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag:
        this.model = {
          left: parseFloat(node.attributes.left || 0.7),
          right: parseFloat(node.attributes.right || 0.7),
          top: parseFloat(node.attributes.top || 0.75),
          bottom: parseFloat(node.attributes.bottom || 0.75),
          header: parseFloat(node.attributes.header || 0.3),
          footer: parseFloat(node.attributes.footer || 0.3),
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

module.exports = PageMarginsXform
