const BaseXform = require('../../base-xform')
const CompositeXform = require('../../composite-xform')

const ColorXform = require('../../style/color-xform')
const CfvoXform = require('./cfvo-xform')

class DatabarXform extends CompositeXform {
  constructor() {
    super()

    this.map = {
      cfvo: (this.cfvoXform = new CfvoXform()),
      color: (this.colorXform = new ColorXform()),
    }
  }

  get tag() {
    return 'dataBar'
  }

  render(xmlStream, model) {
    const { minLength, maxLength, x14Id } = model
    const isGiven = minLength !== undefined || maxLength !== undefined
    const lengths = { minLength: minLength ?? 0, maxLength: maxLength ?? 100 }
    // (the format wants its defaults here if an extended part has 0 and 100)
    const isFull = lengths.minLength === 0 && lengths.maxLength === 100
    xmlStream.openNode(this.tag, {
      ...(isGiven && !(isFull && x14Id) && lengths),
      showValue: BaseXform.toBoolAttribute(model.showValue, true),
    })

    model.cfvo.forEach((cfvo) => {
      this.cfvoXform.render(xmlStream, cfvo)
    })
    // (required, so this is the blue of Excel)
    this.colorXform.render(xmlStream, model.color || { argb: 'FF638EC6' })

    xmlStream.closeNode()
  }

  createNewModel({ attributes }) {
    const model = { cfvo: [] }
    const { minLength, maxLength } = attributes
    if (minLength || maxLength) {
      model.minLength = BaseXform.toIntValue(minLength, 10)
      model.maxLength = BaseXform.toIntValue(maxLength, 90)
    }
    if (!BaseXform.toBoolValue(attributes.showValue, true)) {
      model.showValue = false
    }
    return model
  }

  onParserClose(name, parser) {
    switch (name) {
      case 'cfvo':
        this.model.cfvo.push(parser.model)
        break
      case 'color':
        this.model.color = parser.model
        break
    }
  }
}

module.exports = DatabarXform
