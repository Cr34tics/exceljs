const _ = require('../../../utils/under-dash')
const BaseXform = require('../base-xform')

function booleanToXml(model) {
  return model ? '1' : undefined
}
function pageOrderToXml(model) {
  switch (model) {
    case 'overThenDown':
      return model
    default:
      return undefined
  }
}
function cellCommentsToXml(model) {
  switch (model) {
    case 'atEnd':
    case 'asDisplayed':
      return model
    default:
      return undefined
  }
}
function errorsToXml(model) {
  switch (model) {
    case 'dash':
    case 'blank':
    case 'NA':
      return model
    default:
      return undefined
  }
}
function pageSizeToModel(value) {
  return value !== undefined ? parseInt(value, 10) : undefined
}

class PageSetupXform extends BaseXform {
  get tag() {
    return 'pageSetup'
  }

  render(xmlStream, model) {
    if (model) {
      const attributes = {
        paperSize: BaseXform.toIntAttribute(model.paperSize),
        orientation: model.orientation,
        horizontalDpi: BaseXform.toIntAttribute(model.horizontalDpi),
        verticalDpi: BaseXform.toIntAttribute(model.verticalDpi),
        pageOrder: pageOrderToXml(model.pageOrder),
        blackAndWhite: booleanToXml(model.blackAndWhite),
        draft: booleanToXml(model.draft),
        cellComments: cellCommentsToXml(model.cellComments),
        errors: errorsToXml(model.errors),
        scale: BaseXform.toIntAttribute(model.scale),
        fitToWidth: BaseXform.toIntAttribute(model.fitToWidth),
        fitToHeight: BaseXform.toIntAttribute(model.fitToHeight),
        firstPageNumber: BaseXform.toIntAttribute(model.firstPageNumber),
        // a file without one has 1 in its model, which isn't in use
        useFirstPageNumber: booleanToXml(
          model.firstPageNumber != null &&
            (model.firstPageNumber !== 1 || model.useFirstPageNumber !== false),
        ),
        usePrinterDefaults: BaseXform.toBoolAttribute(
          model.usePrinterDefaults ?? undefined,
        ),
        copies: BaseXform.toIntAttribute(model.copies),
      }
      if (_.some(attributes, (value) => value !== undefined)) {
        xmlStream.leafNode(this.tag, attributes)
      }
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag: {
        const useFirstPageNumber = BaseXform.toBoolValue(
          node.attributes.useFirstPageNumber,
          false,
        )
        this.model = {
          paperSize: pageSizeToModel(node.attributes.paperSize),
          orientation: node.attributes.orientation || 'portrait',
          horizontalDpi: parseInt(
            node.attributes.horizontalDpi || '4294967295',
            10,
          ),
          verticalDpi: parseInt(
            node.attributes.verticalDpi || '4294967295',
            10,
          ),
          pageOrder: node.attributes.pageOrder || 'downThenOver',
          blackAndWhite: BaseXform.toBoolValue(
            node.attributes.blackAndWhite,
            false,
          ),
          draft: BaseXform.toBoolValue(node.attributes.draft, false),
          cellComments: node.attributes.cellComments || 'None',
          errors: node.attributes.errors || 'displayed',
          scale: parseInt(node.attributes.scale || '100', 10),
          fitToWidth: parseInt(node.attributes.fitToWidth || '1', 10),
          fitToHeight: parseInt(node.attributes.fitToHeight || '1', 10),
          firstPageNumber: useFirstPageNumber
            ? parseInt(node.attributes.firstPageNumber || '1', 10)
            : 1,
          useFirstPageNumber,
          // (not the default of the format: LibreOffice ignores the rest of the page
          // setup if a file has it)
          usePrinterDefaults: BaseXform.toBoolValue(
            node.attributes.usePrinterDefaults,
          ),
          copies: parseInt(node.attributes.copies || '1', 10),
        }
        return true
      }
      default:
        return false
    }
  }

  parseText() {}

  parseClose() {
    return false
  }
}

module.exports = PageSetupXform
