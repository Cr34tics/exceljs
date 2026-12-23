const BaseXform = require('../base-xform')

// in the order of the format
const FORMULAS = ['calculatedColumnFormula', 'totalsRowFormula']

class TableColumnXform extends BaseXform {
  get tag() {
    return 'tableColumn'
  }

  prepare(model, options) {
    model.id = options.index + 1
  }

  render(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      id: model.id.toString(),
      name: model.name,
      totalsRowLabel: model.totalsRowLabel,
      totalsRowFunction: model.totalsRowFunction,
      dataDxfId: model.dxfId,
    })
    FORMULAS.forEach((name) => {
      // (the other functions have a formula too, but only in the sheet)
      if (name === 'totalsRowFormula' && model.totalsRowFunction !== 'custom') {
        return
      }
      const array = model[`${name}IsArray`] ? '1' : undefined
      if (model[name]) xmlStream.leafNode(name, { array }, model[name])
    })
    xmlStream.closeNode()
    return true
  }

  parseOpen(node) {
    if (node.name === this.tag) {
      const { attributes } = node
      this.model = {
        name: attributes.name,
        totalsRowLabel: attributes.totalsRowLabel,
        totalsRowFunction: attributes.totalsRowFunction,
        // (older versions wrote dxfId)
        dxfId: BaseXform.toIntValue(attributes.dataDxfId ?? attributes.dxfId),
      }
      return true
    }
    this.formula = FORMULAS.find((name) => name === node.name)
    if (this.formula && BaseXform.toBoolValue(node.attributes.array)) {
      this.model[`${this.formula}IsArray`] = true
    }
    return false
  }

  parseText(text) {
    if (this.formula) {
      this.model[this.formula] = (this.model[this.formula] || '') + text
    }
  }

  parseClose(name) {
    this.formula = undefined
    return name !== this.tag
  }
}

module.exports = TableColumnXform
