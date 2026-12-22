const _ = require('../../../utils/under-dash')
const BaseXform = require('../base-xform')

class SheetFormatPropertiesXform extends BaseXform {
  get tag() {
    return 'sheetFormatPr'
  }

  render(xmlStream, model) {
    if (model) {
      // (required, but a file can leave out the whole element)
      const { defaultRowHeight = 15 } = model
      const attributes = {
        defaultRowHeight,
        outlineLevelRow: model.outlineLevelRow,
        outlineLevelCol: model.outlineLevelCol,
        'x14ac:dyDescent': model.dyDescent,
      }
      if (model.defaultColWidth) {
        attributes.defaultColWidth = model.defaultColWidth
      }

      // default value for 'defaultRowHeight' is 15, this should not be 'custom'
      if (defaultRowHeight !== 15) {
        attributes.customHeight = '1'
      }

      if (_.some(attributes, (value) => value !== undefined)) {
        xmlStream.leafNode('sheetFormatPr', attributes)
      }
    }
  }

  parseOpen(node) {
    if (node.name === 'sheetFormatPr') {
      this.model = {
        defaultRowHeight: parseFloat(node.attributes.defaultRowHeight || '15'),
        dyDescent: parseFloat(node.attributes['x14ac:dyDescent'] || '0'),
        outlineLevelRow: parseInt(node.attributes.outlineLevelRow || '0', 10),
        outlineLevelCol: parseInt(node.attributes.outlineLevelCol || '0', 10),
      }
      if (node.attributes.defaultColWidth) {
        this.model.defaultColWidth = parseFloat(node.attributes.defaultColWidth)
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

module.exports = SheetFormatPropertiesXform
