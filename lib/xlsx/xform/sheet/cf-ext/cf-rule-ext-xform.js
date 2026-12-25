const { randomBytes } = require('crypto')

/**
 * Generates a RFC 4122 version 4 UUID using cryptographically random bytes.
 * Uses crypto.randomBytes() which is available natively in Node.js and via
 * Browserify's crypto-browserify shim in browser builds.
 * Bit manipulation sets version (4) in byte 6 and the RFC 4122 variant in byte 8.
 */
/* eslint-disable no-bitwise -- RFC 4122 UUID generation requires bit manipulation */
function uuidv4() {
  const buf = randomBytes(16)
  buf[6] = (buf[6] & 0x0f) | 0x40
  buf[8] = (buf[8] & 0x3f) | 0x80
  const hex = buf.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const BaseXform = require('../../base-xform')
const CompositeXform = require('../../composite-xform')

const DxfXform = require('../../style/dxf-xform')
const CfRuleXform = require('../cf/cf-rule-xform')
const ColorScaleExtXform = require('./color-scale-ext-xform')
const DatabarExtXform = require('./databar-ext-xform')
const FExtXform = require('./f-ext-xform')
const IconSetExtXform = require('./icon-set-ext-xform')

const extIcons = {
  __proto__: null,
  '3Triangles': true,
  '3Stars': true,
  '5Boxes': true,
}

class CfRuleExtXform extends CompositeXform {
  constructor() {
    super()

    this.map = {
      'x14:dataBar': (this.databarXform = new DatabarExtXform()),
      'x14:iconSet': (this.iconSetXform = new IconSetExtXform()),
      // Excel puts any rule here that refers to another sheet. A save writes these
      // as other rules, because they don't need this part.
      'x14:colorScale': new ColorScaleExtXform(),
      'x14:dxf': new DxfXform('x14:dxf'),
      'xm:f': new FExtXform(),
    }
    this.cfRuleXform = new CfRuleXform()
  }

  get tag() {
    return 'x14:cfRule'
  }

  static isExt(rule) {
    // without values, there is nothing to show
    if (!rule.cfvo?.length) return false

    // is this rule primitive?
    if (rule.type === 'dataBar') {
      return DatabarExtXform.isExt(rule)
    }
    if (rule.type === 'iconSet') {
      if (rule.custom || extIcons[rule.iconSet]) {
        return true
      }
    }
    return false
  }

  prepare(model) {
    model.x14Id = CfRuleExtXform.isExt(model)
      ? `{${uuidv4()}}`.toUpperCase()
      : undefined
  }

  render(xmlStream, model) {
    if (!CfRuleExtXform.isExt(model)) {
      return
    }

    switch (model.type) {
      case 'dataBar':
        this.renderDataBar(xmlStream, model)
        break
      case 'iconSet':
        this.renderIconSet(xmlStream, model)
        break
    }
  }

  renderDataBar(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'dataBar',
      id: model.x14Id,
    })

    this.databarXform.render(xmlStream, model)

    xmlStream.closeNode()
  }

  renderIconSet(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'iconSet',
      priority: model.priority,
      id: model.x14Id || `{${uuidv4()}}`,
    })

    this.iconSetXform.render(xmlStream, model)

    xmlStream.closeNode()
  }

  createNewModel(node) {
    const { type, id, priority } = node.attributes
    // (a file can leave the type out, as the main part of the rule has it)
    return !type || /^(dataBar|iconSet)$/.test(type)
      ? { type, x14Id: id, priority: BaseXform.toIntValue(priority) }
      : this.cfRuleXform.createNewModel(node)
  }

  onParserClose(name, parser) {
    switch (name) {
      case 'xm:f':
        this.model.formulae ??= []
        this.model.formulae.push(parser.model)
        break
      case 'x14:dxf':
        this.model.style = parser.model
        break
      default:
        Object.assign(this.model, parser.model)
        break
    }
  }
}

module.exports = CfRuleExtXform
