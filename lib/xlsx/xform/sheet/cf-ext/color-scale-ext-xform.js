const ColorXform = require('../../style/color-xform')
const ColorScaleXform = require('../cf/color-scale-xform')
const CfvoExtXform = require('./cfvo-ext-xform')

// (only to read one, see CfRuleExtXform)
class ColorScaleExtXform extends ColorScaleXform {
  constructor() {
    super()

    this.map = {
      'x14:cfvo': new CfvoExtXform(),
      'x14:color': new ColorXform('x14:color'),
    }
  }

  get tag() {
    return 'x14:colorScale'
  }

  onParserClose(name, parser) {
    super.onParserClose(name.replace('x14:', ''), parser)
  }
}

module.exports = ColorScaleExtXform
