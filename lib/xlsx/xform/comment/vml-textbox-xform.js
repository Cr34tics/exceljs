const BaseXform = require('../base-xform')

// centimetres in each unit
const UNITS = { __proto__: null, cm: 1, in: 2.54, pt: 2.54 / 72, pc: 2.54 / 6 }

class VmlTextboxXform extends BaseXform {
  get tag() {
    return 'v:textbox'
  }

  conversionUnit(value, multiple, unit) {
    return `${parseFloat(value) * multiple.toFixed(2)}${unit}`
  }

  reverseConversionUnit(inset = '') {
    const margins = inset.split(',')
    // what the format has for a margin that is left out
    return [0.25, 0.13, 0.25, 0.13].map((margin, index) => {
      const value = parseFloat(margins[index])
      const unit = margins[index]?.trim().slice(-2).toLowerCase()
      return Number.isNaN(value)
        ? margin
        : Number((value * (UNITS[unit] ?? 0.1)).toFixed(2))
    })
  }

  render(xmlStream, model) {
    const attributes = {
      style: 'mso-direction-alt:auto',
    }
    if (model && model.note) {
      let { inset } = model.note && model.note.margins
      if (Array.isArray(inset)) {
        inset = inset
          .map((margin) => this.conversionUnit(margin, 10, 'mm'))
          .join(',')
      }
      if (inset) {
        attributes.inset = inset
      }
    }
    xmlStream.openNode('v:textbox', attributes)
    xmlStream.leafNode('div', { style: 'text-align:left' })
    xmlStream.closeNode()
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag:
        this.model = {
          inset: this.reverseConversionUnit(node.attributes.inset),
        }
        return true
      default:
        return true
    }
  }

  parseText() {}

  parseClose(name) {
    switch (name) {
      case this.tag:
        return false
      default:
        return true
    }
  }
}

module.exports = VmlTextboxXform
