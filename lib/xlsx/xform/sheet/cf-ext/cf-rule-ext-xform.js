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

const DatabarExtXform = require('./databar-ext-xform')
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
    }
  }

  get tag() {
    return 'x14:cfRule'
  }

  static isExt(rule) {
    // without values, there is nothing to show
    if (!rule.cfvo) return false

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

  createNewModel({ attributes }) {
    return {
      type: attributes.type,
      x14Id: attributes.id,
      priority: BaseXform.toIntValue(attributes.priority),
    }
  }

  onParserClose(name, parser) {
    Object.assign(this.model, parser.model)
  }
}

module.exports = CfRuleExtXform
