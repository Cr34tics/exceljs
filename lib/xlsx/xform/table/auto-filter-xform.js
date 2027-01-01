const BaseXform = require('../base-xform')

const FilterColumnXform = require('./filter-column-xform')

class AutoFilterXform extends BaseXform {
  constructor() {
    super()

    this.map = {
      filterColumn: new FilterColumnXform(),
    }
  }

  get tag() {
    return 'autoFilter'
  }

  prepare(model) {
    model.columns.forEach((column, index) => {
      this.map.filterColumn.prepare(column, { index })
    })
  }

  render(xmlStream, model) {
    xmlStream.openNode(this.tag, { ref: model.autoFilterRef })

    model.columns.forEach((column) => {
      this.map.filterColumn.render(xmlStream, column)
    })

    xmlStream.closeNode()
    return true
  }

  parseOpen(node) {
    if (this._skipped) return true
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    switch (node.name) {
      case this.tag:
        this.model = {
          autoFilterRef: node.attributes.ref,
          columns: [],
        }
        return true

      // (a save leaves them out)
      case 'sortState':
      case 'extLst':
        this._skipped = node.name
        return true

      default:
        this.parser = this.map[node.name]
        if (this.parser) {
          this.parseOpen(node)
          return true
        }
        throw new Error(
          `Unexpected xml node in parseOpen: ${JSON.stringify(node)}`,
        )
    }
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  parseClose(name) {
    if (this._skipped) {
      if (name === this._skipped) this._skipped = undefined
      return true
    }
    if (this.parser) {
      if (!this.parser.parseClose(name)) {
        this.model.columns.push(this.parser.model)
        this.parser = undefined
      }
      return true
    }
    switch (name) {
      case this.tag:
        return false
      default:
        throw new Error(`Unexpected xml node in parseClose: ${name}`)
    }
  }
}

module.exports = AutoFilterXform
