const BaseXform = require('../base-xform')
const utils = require('../../../utils/utils')
const colCache = require('../../../utils/col-cache')

const CellXform = require('./cell-xform')

class RowXform extends BaseXform {
  constructor(options) {
    super()

    this.maxItems = options && options.maxItems
    this.map = {
      c: new CellXform(),
    }
  }

  get tag() {
    return 'row'
  }

  prepare(model, options) {
    const styleId = options.styles.addStyleModel(model.style)
    if (styleId) {
      model.styleId = styleId
    }
    const cellXform = this.map.c
    model.cells.forEach((cellModel) => {
      cellXform.prepare(cellModel, options)
    })
  }

  render(xmlStream, model, options) {
    xmlStream.openNode('row')
    xmlStream.addAttribute('r', model.number)
    if (utils.isSize(model.height)) {
      xmlStream.addAttribute('ht', model.height)
      // (without it, the row still adapts to its values)
      if (model.height !== model.autoHeight) {
        xmlStream.addAttribute('customHeight', '1')
      }
    }
    if (model.hidden) {
      xmlStream.addAttribute('hidden', '1')
    }
    if (model.min > 0 && model.max > 0 && model.min <= model.max) {
      xmlStream.addAttribute('spans', `${model.min}:${model.max}`)
    }
    if (model.styleId) {
      xmlStream.addAttribute('s', model.styleId)
      xmlStream.addAttribute('customFormat', '1')
    }
    xmlStream.addAttribute('x14ac:dyDescent', '0.25')
    if (model.outlineLevel) {
      xmlStream.addAttribute(
        'outlineLevel',
        BaseXform.toIntAttribute(model.outlineLevel),
      )
    }
    if (model.collapsed) {
      xmlStream.addAttribute('collapsed', '1')
    }

    const cellXform = this.map.c
    model.cells.forEach((cellModel) => {
      cellXform.render(xmlStream, cellModel, options)
    })

    xmlStream.closeNode()
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    if (node.name === 'row') {
      // the number is optional, a row without one is the next row
      const number = parseInt(node.attributes.r, 10)
      this.number = number || (this.number || 0) + 1
      this.isCounted = !number
      const spans = node.attributes.spans
        ? node.attributes.spans.split(':').map((span) => parseInt(span, 10))
        : [undefined, undefined]
      const model = (this.model = {
        number: this.number,
        min: spans[0],
        max: spans[1],
        cells: [],
      })
      // (the format ignores a style without customFormat)
      if (utils.parseBoolean(node.attributes.customFormat)) {
        model.styleId = parseInt(node.attributes.s, 10) || 0
        if (!model.styleId) model.isPlain = true
      }
      if (utils.parseBoolean(node.attributes.hidden)) {
        model.hidden = true
      }
      if (utils.parseBoolean(node.attributes.bestFit)) {
        model.bestFit = true
      }
      if (node.attributes.ht) {
        model.height = parseFloat(node.attributes.ht)
        // (that a program has calculated, and not a user has set)
        if (!utils.parseBoolean(node.attributes.customHeight)) {
          model.autoHeight = model.height
        }
      }
      if (node.attributes.outlineLevel) {
        model.outlineLevel = parseInt(node.attributes.outlineLevel, 10)
      }
      if (utils.parseBoolean(node.attributes.collapsed)) {
        model.collapsed = true
      }
      return true
    }

    this.parser = this.map[node.name]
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
        const cell = this.parser.model
        const { cells } = this.model
        if (cell.address) {
          if (this.isCounted && !cells.length) {
            // the count doesn't know of rows that are not in the file
            const { row } = colCache.decodeAddress(cell.address)
            this.number = this.model.number = row || this.number
          }
        } else {
          // optional as well
          const previous = cells[cells.length - 1]
          const col = previous && colCache.decodeAddress(previous.address).col
          cell.address = colCache.encodeAddress(this.number, (col || 0) + 1)
        }
        cells.push(cell)
        if (this.maxItems && cells.length > this.maxItems) {
          throw new Error(`Max column count (${this.maxItems}) exceeded`)
        }
        this.parser = undefined
      }
      return true
    }
    // the end of an element that is not known is not the end of the row
    return name !== 'row'
  }

  reconcile(model, options) {
    // (with the default style on purpose, it doesn't take that of its columns)
    const isStyled = model.styleId || (model.isPlain && options.hasColumnStyles)
    model.style = isStyled
      ? options.styles?.getStyleModel(model.styleId || 0)
      : {}
    delete model.isPlain
    if (model.styleId !== undefined) {
      model.styleId = undefined
    }

    const cellXform = this.map.c
    model.cells.forEach((cellModel) => {
      cellXform.reconcile(cellModel, options)
    })
  }
}

module.exports = RowXform
