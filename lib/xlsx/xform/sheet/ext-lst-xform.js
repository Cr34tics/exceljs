/* eslint-disable max-classes-per-file */
const CompositeXform = require('../composite-xform')

const ConditionalFormattingsExt = require('./cf-ext/conditional-formattings-ext-xform')
const DataValidationsXform = require('./data-validations-xform')

// Excel puts a validation here if it refers to another sheet. A save writes it as any
// other one, because it doesn't need this part.
class DataValidationsExtXform extends DataValidationsXform {
  parseOpen(node) {
    // the cells are the text of an element here
    if (node.name === 'xm:sqref') this._formula = []
    else super.parseOpen({ ...node, name: node.name.replace('x14:', '') })
  }

  parseClose(name) {
    if (name === 'xm:sqref') {
      this._address = this._formula.join('')
      this._formula = undefined
      return true
    }
    // (without the line breaks around <xm:f>)
    if (this._formula && name.startsWith('x14:formula')) {
      this._formula = [this._formula.join('').trim()]
    }
    return super.parseClose(name.replace('x14:', ''))
  }
}

class ExtXform extends CompositeXform {
  constructor(options) {
    super()
    this.map = {
      'x14:conditionalFormattings': (this.conditionalFormattings =
        new ConditionalFormattingsExt()),
      'x14:dataValidations': new DataValidationsExtXform(options),
    }
  }

  get tag() {
    return 'ext'
  }

  hasContent(model) {
    return this.conditionalFormattings.hasContent(model.conditionalFormattings)
  }

  prepare(model, options) {
    this.conditionalFormattings.prepare(model.conditionalFormattings, options)
  }

  render(xmlStream, model) {
    xmlStream.openNode('ext', {
      uri: '{78C0D931-6437-407d-A8EE-F0AAD7539E65}',
      'xmlns:x14':
        'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main',
    })

    this.conditionalFormattings.render(xmlStream, model.conditionalFormattings)

    xmlStream.closeNode()
  }

  createNewModel() {
    return {}
  }

  onParserClose(name, parser) {
    this.model[name] = parser.model
  }
}

class ExtLstXform extends CompositeXform {
  constructor(options) {
    super()

    this.map = {
      ext: (this.ext = new ExtXform(options)),
    }
  }

  get tag() {
    return 'extLst'
  }

  prepare(model, options) {
    this.ext.prepare(model, options)
  }

  hasContent(model) {
    return this.ext.hasContent(model)
  }

  render(xmlStream, model) {
    if (!this.hasContent(model)) {
      return
    }

    xmlStream.openNode('extLst')
    this.ext.render(xmlStream, model)
    xmlStream.closeNode()
  }

  createNewModel() {
    return {}
  }

  onParserClose(name, parser) {
    Object.assign(this.model, parser.model)
  }
}

module.exports = ExtLstXform
