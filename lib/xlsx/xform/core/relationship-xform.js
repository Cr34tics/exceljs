const utils = require('../../../utils/utils')
const BaseXform = require('../base-xform')

class RelationshipXform extends BaseXform {
  render(xmlStream, model) {
    xmlStream.leafNode('Relationship', model)
  }

  parseOpen(node) {
    switch (node.name) {
      case 'Relationship':
        this.model = node.attributes
        this.model.Type = utils.fromStrict(this.model.Type)
        return true
      default:
        return false
    }
  }

  parseText() {}

  parseClose() {
    return false
  }
}

module.exports = RelationshipXform
