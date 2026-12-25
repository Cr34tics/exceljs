const BaseXform = require('../../base-xform')
const CompositeXform = require('../../composite-xform')

const CfvoXform = require('../cf/cfvo-xform')
const FExtXform = require('./f-ext-xform')

class CfvoExtXform extends CompositeXform {
  constructor() {
    super()

    this.map = {
      'xm:f': (this.fExtXform = new FExtXform()),
    }
  }

  get tag() {
    return 'x14:cfvo'
  }

  render(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: model.type,
      gte: BaseXform.toBoolAttribute(model.gte ?? true, true),
    })
    if (model.value != null) {
      this.fExtXform.render(xmlStream, model.value)
    }
    xmlStream.closeNode()
  }

  createNewModel({ attributes }) {
    const model = { type: attributes.type }
    if (!BaseXform.toBoolValue(attributes.gte, true)) model.gte = false
    return model
  }

  onParserClose(name, parser) {
    switch (name) {
      case 'xm:f':
        this.model.value = CfvoXform.toValue(parser.model) || 0
        break
    }
  }
}

module.exports = CfvoExtXform
