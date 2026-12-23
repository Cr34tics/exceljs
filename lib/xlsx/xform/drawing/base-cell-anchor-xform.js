const BaseXform = require('../base-xform')

// a symbol, because a file can give a relationship any other property
const MEDIA_NAME = Symbol('mediaName')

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
            // (Excel leaves twoCell out)
            editAs:
              node.attributes.editAs ||
              (this.tag === 'xdr:twoCellAnchor' ? 'twoCell' : 'oneCell'),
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
      if (!rel?.Target) {
        return undefined
      }
      // only once, as many pictures can share a target of any length
      rel[MEDIA_NAME] ??=
        rel.Target.match(/\/media\/([^/]+[.][a-zA-Z0-9]{3,4})/)?.[1] ?? ''
      return options.media[options.mediaIndex[rel[MEDIA_NAME]]]
    }
    return undefined
  }
}

module.exports = BaseCellAnchorXform
