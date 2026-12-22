const TextXform = require('./text-xform')
const RichTextXform = require('./rich-text-xform')
const PhoneticTextXform = require('./phonetic-text-xform')

const BaseXform = require('../base-xform')

// <si>
//   <r></r><r></r>...
// </si>
// <si>
//   <t></t>
// </si>

class SharedStringXform extends BaseXform {
  constructor(model) {
    super()

    this.model = model

    this.map = {
      r: new RichTextXform(),
      t: new TextXform(),
      rPh: new PhoneticTextXform(),
    }
  }

  get tag() {
    return 'si'
  }

  render(xmlStream, model) {
    xmlStream.openNode(this.tag)
    if (model && model.hasOwnProperty('richText') && model.richText) {
      if (model.richText.length) {
        model.richText.forEach((text) => {
          this.map.r.render(xmlStream, text)
        })
      } else {
        this.map.t.render(xmlStream, '')
      }
    } else if (model !== undefined && model !== null) {
      this.map.t.render(xmlStream, model)
    }
    xmlStream.closeNode()
  }

  parseOpen(node) {
    const { name } = node
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    if (name === this.tag) {
      this.model = ''
      return true
    }
    this.parser = this.map[name]
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    return false
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  parseClose(name) {
    if (this.parser) {
      if (!this.parser.parseClose(name)) {
        switch (name) {
          case 'r':
            if (!this.model.richText) {
              this.model = { richText: [] }
            }
            this.model.richText.push(this.parser.model)
            break
          case 't':
            // beside runs, it's the runs that are the string
            if (!this.model.richText) {
              this.model += this.parser.model
            }
            break
          default:
            break
        }
        this.parser = undefined
      }
      return true
    }
    switch (name) {
      case this.tag:
        return false
      default:
        return true
    }
  }
}

module.exports = SharedStringXform
