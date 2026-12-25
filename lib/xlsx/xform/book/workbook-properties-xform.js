const BaseXform = require('../base-xform')

class WorksheetPropertiesXform extends BaseXform {
  render(xmlStream, model) {
    xmlStream.leafNode('workbookPr', {
      date1904: model.date1904 ? 1 : undefined,
      defaultThemeVersion: 164011,
      // (tells Excel to warn before it saves personal data, so only if the file had it)
      filterPrivacy: model.filterPrivacy ? 1 : undefined,
    })
  }

  parseOpen(node) {
    if (node.name === 'workbookPr') {
      this.model = {
        date1904: BaseXform.toBoolValue(node.attributes.date1904, false),
      }
      if (BaseXform.toBoolValue(node.attributes.filterPrivacy, false)) {
        this.model.filterPrivacy = true
      }
      return true
    }
    return false
  }

  parseText() {}

  parseClose() {
    return false
  }
}

module.exports = WorksheetPropertiesXform
