const _ = require('../../../utils/under-dash')
const BaseXform = require('../base-xform')

function booleanToXml(model) {
  return model ? '1' : undefined
}

class PrintOptionsXform extends BaseXform {
  get tag() {
    return 'printOptions'
  }

  render(xmlStream, model) {
    if (model) {
      const attributes = {
        headings: booleanToXml(model.showRowColHeaders),
        gridLines: booleanToXml(model.showGridLines),
        horizontalCentered: booleanToXml(model.horizontalCentered),
        verticalCentered: booleanToXml(model.verticalCentered),
      }
      if (_.some(attributes, (value) => value !== undefined)) {
        xmlStream.leafNode(this.tag, attributes)
      }
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag:
        this.model = {
          showRowColHeaders: BaseXform.toBoolValue(
            node.attributes.headings,
            false,
          ),
          showGridLines: BaseXform.toBoolValue(
            node.attributes.gridLines,
            false,
          ),
          horizontalCentered: BaseXform.toBoolValue(
            node.attributes.horizontalCentered,
            false,
          ),
          verticalCentered: BaseXform.toBoolValue(
            node.attributes.verticalCentered,
            false,
          ),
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

module.exports = PrintOptionsXform
