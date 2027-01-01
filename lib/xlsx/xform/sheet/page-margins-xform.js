const _ = require('../../../utils/under-dash')
const HiddenMap = require('../../../utils/hidden-map')
const BaseXform = require('../base-xform')

const DEFAULTS = {
  left: 0.7,
  right: 0.7,
  top: 0.75,
  bottom: 0.75,
  header: 0.3,
  footer: 0.3,
}
const SIDES = Object.keys(DEFAULTS)

// the margins that a sheet only has for programs, because its file gives none
const filledIn = new HiddenMap()

class PageMarginsXform extends BaseXform {
  get tag() {
    return 'pageMargins'
  }

  render(xmlStream, model) {
    // (other programs can have other defaults than Excel)
    if (filledIn.has(model) && _.isEqual({ ...model }, DEFAULTS)) return
    if (model && SIDES.some((side) => model[side] !== undefined)) {
      // (the format requires all six)
      const attributes = {}
      SIDES.forEach((side) => {
        attributes[side] = model[side] ?? DEFAULTS[side]
      })
      xmlStream.leafNode(this.tag, attributes)
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag:
        this.model = {}
        SIDES.forEach((side) => {
          this.model[side] = parseFloat(node.attributes[side] || DEFAULTS[side])
        })
        return true
      default:
        return false
    }
  }

  parseText() {}

  parseClose() {
    return false
  }

  // Those of a sheet without any, or whose model is a copy of one without any
  static fillIn(pageSetup, old) {
    pageSetup.margins ||= { ...DEFAULTS }
    if (!old || filledIn.has(old)) filledIn.set(pageSetup.margins, true)
  }
}

PageMarginsXform.DEFAULTS = DEFAULTS

module.exports = PageMarginsXform
