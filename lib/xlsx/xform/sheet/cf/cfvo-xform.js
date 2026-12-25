const BaseXform = require('../../base-xform')

class CfvoXform extends BaseXform {
  // a number, or a formula such as $B$1
  static toValue(text) {
    return text?.trim() && Number.isFinite(Number(text)) ? Number(text) : text
  }

  get tag() {
    return 'cfvo'
  }

  render(xmlStream, model) {
    xmlStream.leafNode(this.tag, {
      // autoMin and autoMax are only for the extended part
      type: model.type?.replace(/^autoM/, 'm'),
      val: model.value,
      gte: BaseXform.toBoolAttribute(model.gte ?? true, true),
    })
  }

  parseOpen(node) {
    this.model = {
      type: node.attributes.type,
      value: CfvoXform.toValue(node.attributes.val),
    }
    if (!BaseXform.toBoolValue(node.attributes.gte, true)) {
      this.model.gte = false
    }
  }

  parseClose(name) {
    return name !== this.tag
  }
}

module.exports = CfvoXform
