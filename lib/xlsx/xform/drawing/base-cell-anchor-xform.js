const BaseXform = require('../base-xform')

class BaseCellAnchorXform extends BaseXform {
  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    switch (node.name) {
      case this.tag:
        this.reset()
        this.model = {
          range: {
            editAs: node.attributes.editAs || 'oneCell',
          },
        }
        break
      default:
        this.parser = this.map[node.name]
        if (this.parser) {
          this.parser.parseOpen(node)
        }
        break
    }
    return true
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  reconcilePicture(model, options) {
    if (model && model.rId) {
      const rel = options.rels[model.rId]
      // only once, as many pictures can share a target of any length
      rel.mediaName ??= rel.Target.split('/media/').pop()
      return options.media[options.mediaIndex[rel.mediaName]]
    }
    return undefined
  }
}

module.exports = BaseCellAnchorXform
