const _ = require('../../../../utils/under-dash')
const utils = require('../../../../utils/utils')
const BaseXform = require('../../base-xform')

const ConditionalFormattingXform = require('./conditional-formatting-xform')

class ConditionalFormattingsXform extends BaseXform {
  constructor() {
    super()

    this.cfXform = new ConditionalFormattingXform()
  }

  get tag() {
    return 'conditionalFormatting'
  }

  reset() {
    this.model = []
  }

  prepare(model, options) {
    // ensure each rule has a priority value
    let lastPriority = model.reduce(
      (p, cf) => Math.max(p, ...cf.rules.map((rule) => rule.priority || 0)),
      0,
    )
    model.forEach((cf) => {
      cf.rules.forEach((rule) => {
        if (!rule.priority) {
          rule.priority = ++lastPriority
        }

        // the id of an earlier save must not outlive the style
        rule.dxfId = rule.style
          ? options.styles.addDxfStyle(rule.style)
          : undefined

        // a date is a number in a formula, and NaN would be a name
        if (Array.isArray(rule.formulae)) {
          rule.formulae = rule.formulae.map((formula) => {
            const value = _.isDate(formula)
              ? utils.dateToExcel(formula, options.date1904)
              : formula
            const isWrong = typeof value === 'number' && !Number.isFinite(value)
            return isWrong ? '#NUM!' : value
          })
        }
      })
    })
  }

  render(xmlStream, model) {
    model.forEach((cf) => {
      this.cfXform.render(xmlStream, cf)
    })
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }

    switch (node.name) {
      case 'conditionalFormatting':
        this.parser = this.cfXform
        this.parser.parseOpen(node)
        return true

      default:
        return false
    }
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  parseClose(name) {
    if (this.parser) {
      if (!this.parser.parseClose(name)) {
        this.model.push(this.parser.model)
        this.parser = undefined
        return false
      }
      return true
    }
    return false
  }

  reconcile(model, options) {
    model.forEach((cf) => {
      cf.rules.forEach((rule) => {
        if (rule.dxfId !== undefined) {
          rule.style = options.styles?.getDxfStyle(rule.dxfId)
          delete rule.dxfId
        }
        // a bar without an extended part, which a save would add
        if (rule.type === 'dataBar' && rule.gradient === undefined) {
          rule.gradient = true
          rule.minLength ??= 10
          rule.maxLength ??= 90
        }
      })
    })
  }
}

module.exports = ConditionalFormattingsXform
