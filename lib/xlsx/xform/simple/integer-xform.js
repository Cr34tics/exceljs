const BaseXform = require('../base-xform')

class IntegerXform extends BaseXform {
  constructor(options) {
    super()

    this.tag = options.tag
    this.attr = options.attr
    this.attrs = options.attrs

    // option to render zero
    this.zero = options.zero
  }

  render(xmlStream, model) {
    // int is different to float in that zero is not rendered, except with the
    // option: in an attribute only 0 itself, not null. (As text NaN too, as
    // LibreOffice shows an image in row NaN, but not one without a row.)
    if (model || (this.zero && (!this.attr || model === 0))) {
      xmlStream.openNode(this.tag)
      if (this.attrs) {
        xmlStream.addAttributes(this.attrs)
      }
      if (this.attr) {
        xmlStream.addAttribute(this.attr, model)
      } else {
        xmlStream.writeText(model)
      }
      xmlStream.closeNode()
    }
  }

  parseOpen(node) {
    if (node.name === this.tag) {
      if (this.attr) {
        // (only fonts have an attr here, and a font size may have a fraction)
        this.model = parseFloat(node.attributes[this.attr])
      } else {
        this.text = []
      }
      return true
    }
    return false
  }

  parseText(text) {
    if (!this.attr) {
      this.text.push(text)
    }
  }

  parseClose() {
    if (!this.attr) {
      this.model = parseInt(this.text.join('') || 0, 10)
    }
    return false
  }
}

module.exports = IntegerXform
