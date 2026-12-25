const BaseXform = require('../../base-xform')
const CompositeXform = require('../../composite-xform')

const ColorXform = require('../../style/color-xform')
const CfvoExtXform = require('./cfvo-ext-xform')

// what <dataBar> can't hold
const EXT_ONLY = [
  'border',
  'negativeBarColorSameAsPositive',
  'negativeBarBorderColorSameAsPositive',
  'axisPosition',
  'direction',
  'borderColor',
  'negativeBorderColor',
  'negativeFillColor',
  'axisColor',
]

class DatabarExtXform extends CompositeXform {
  constructor() {
    super()

    this.map = {
      'x14:cfvo': (this.cfvoXform = new CfvoExtXform()),
      'x14:borderColor': (this.borderColorXform = new ColorXform(
        'x14:borderColor',
      )),
      'x14:negativeBorderColor': (this.negativeBorderColorXform =
        new ColorXform('x14:negativeBorderColor')),
      'x14:negativeFillColor': (this.negativeFillColorXform = new ColorXform(
        'x14:negativeFillColor',
      )),
      'x14:axisColor': (this.axisColorXform = new ColorXform('x14:axisColor')),
      // (only for a rule without a <dataBar>, which has the color otherwise)
      'x14:fillColor': new ColorXform('x14:fillColor'),
    }
  }

  static isExt(rule) {
    // not all databars need ext
    return (
      !rule.gradient ||
      EXT_ONLY.some((key) => rule[key] != null) ||
      rule.cfvo?.some(({ type }) => /^auto/.test(type))
    )
  }

  get tag() {
    return 'x14:dataBar'
  }

  render(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      minLength: BaseXform.toIntAttribute(model.minLength, 0, true),
      maxLength: BaseXform.toIntAttribute(model.maxLength, 100, true),
      showValue: BaseXform.toBoolAttribute(model.showValue ?? true, true),
      border: BaseXform.toBoolAttribute(model.border, false),
      gradient: BaseXform.toBoolAttribute(model.gradient, true),
      negativeBarColorSameAsPositive: BaseXform.toBoolAttribute(
        model.negativeBarColorSameAsPositive,
      ),
      negativeBarBorderColorSameAsPositive: BaseXform.toBoolAttribute(
        model.negativeBarBorderColorSameAsPositive,
        true,
      ),
      axisPosition: BaseXform.toAttribute(model.axisPosition, 'auto'),
      direction: BaseXform.toAttribute(model.direction, 'context'),
    })

    model.cfvo.forEach((cfvo) => {
      this.cfvoXform.render(xmlStream, cfvo)
    })

    this.borderColorXform.render(xmlStream, model.borderColor)
    this.negativeFillColorXform.render(xmlStream, model.negativeFillColor)
    this.negativeBorderColorXform.render(xmlStream, model.negativeBorderColor)
    this.axisColorXform.render(xmlStream, model.axisColor)

    xmlStream.closeNode()
  }

  createNewModel({ attributes }) {
    const model = {
      cfvo: [],
      minLength: BaseXform.toIntValue(attributes.minLength, 10),
      maxLength: BaseXform.toIntValue(attributes.maxLength, 90),
      border: BaseXform.toBoolValue(attributes.border, false),
      gradient: BaseXform.toBoolValue(attributes.gradient, true),
      negativeBarColorSameAsPositive: BaseXform.toBoolValue(
        attributes.negativeBarColorSameAsPositive,
        false,
      ),
      negativeBarBorderColorSameAsPositive: BaseXform.toBoolValue(
        attributes.negativeBarBorderColorSameAsPositive,
        true,
      ),
      axisPosition: BaseXform.toStringValue(attributes.axisPosition, 'auto'),
      direction: BaseXform.toStringValue(attributes.direction, 'context'),
    }
    if (!BaseXform.toBoolValue(attributes.showValue, true)) {
      model.showValue = false
    }
    return model
  }

  onParserClose(name, parser) {
    const [, prop] = name.split(':')
    switch (prop) {
      case 'cfvo':
        this.model.cfvo.push(parser.model)
        break

      case 'fillColor':
        this.model.color = parser.model
        break

      default:
        this.model[prop] = parser.model
        break
    }
  }
}

module.exports = DatabarExtXform
