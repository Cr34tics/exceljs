const _ = require('../../../utils/under-dash')
const BaseXform = require('../base-xform')

function booleanToXml(model, value) {
  return model ? value : undefined
}

function xmlToBoolean(value, equals) {
  return BaseXform.toBoolValue(value) === equals ? true : undefined
}

class SheetProtectionXform extends BaseXform {
  get tag() {
    return 'sheetProtection'
  }

  render(xmlStream, model) {
    if (model) {
      const attributes = {
        sheet: booleanToXml(model.sheet, '1'),
        selectLockedCells: model.selectLockedCells === false ? '1' : undefined,
        selectUnlockedCells:
          model.selectUnlockedCells === false ? '1' : undefined,
        formatCells: booleanToXml(model.formatCells, '0'),
        formatColumns: booleanToXml(model.formatColumns, '0'),
        formatRows: booleanToXml(model.formatRows, '0'),
        insertColumns: booleanToXml(model.insertColumns, '0'),
        insertRows: booleanToXml(model.insertRows, '0'),
        insertHyperlinks: booleanToXml(model.insertHyperlinks, '0'),
        deleteColumns: booleanToXml(model.deleteColumns, '0'),
        deleteRows: booleanToXml(model.deleteRows, '0'),
        sort: booleanToXml(model.sort, '0'),
        autoFilter: booleanToXml(model.autoFilter, '0'),
        pivotTables: booleanToXml(model.pivotTables, '0'),
      }
      if (model.sheet) {
        attributes.password = model.passwordHash
        attributes.algorithmName = model.algorithmName
        attributes.hashValue = model.hashValue
        attributes.saltValue = model.saltValue
        attributes.spinCount = model.spinCount
        attributes.objects = booleanToXml(model.objects === false, '1')
        attributes.scenarios = booleanToXml(model.scenarios === false, '1')
      }
      if (_.some(attributes, (value) => value !== undefined)) {
        xmlStream.leafNode(this.tag, attributes)
      }
    }
  }

  parseOpen(node) {
    switch (node.name) {
      case this.tag:
        this.model = {
          sheet: xmlToBoolean(node.attributes.sheet, true),
          objects: BaseXform.toBoolValue(node.attributes.objects)
            ? false
            : undefined,
          scenarios: BaseXform.toBoolValue(node.attributes.scenarios)
            ? false
            : undefined,
          selectLockedCells: BaseXform.toBoolValue(
            node.attributes.selectLockedCells,
          )
            ? false
            : undefined,
          selectUnlockedCells: BaseXform.toBoolValue(
            node.attributes.selectUnlockedCells,
          )
            ? false
            : undefined,
          formatCells: xmlToBoolean(node.attributes.formatCells, false),
          formatColumns: xmlToBoolean(node.attributes.formatColumns, false),
          formatRows: xmlToBoolean(node.attributes.formatRows, false),
          insertColumns: xmlToBoolean(node.attributes.insertColumns, false),
          insertRows: xmlToBoolean(node.attributes.insertRows, false),
          insertHyperlinks: xmlToBoolean(
            node.attributes.insertHyperlinks,
            false,
          ),
          deleteColumns: xmlToBoolean(node.attributes.deleteColumns, false),
          deleteRows: xmlToBoolean(node.attributes.deleteRows, false),
          sort: xmlToBoolean(node.attributes.sort, false),
          autoFilter: xmlToBoolean(node.attributes.autoFilter, false),
          pivotTables: xmlToBoolean(node.attributes.pivotTables, false),
        }
        // the hash that Excel wrote until 2010
        if (node.attributes.password) {
          this.model.passwordHash = node.attributes.password
        }
        if (node.attributes.algorithmName) {
          this.model.algorithmName = node.attributes.algorithmName
          this.model.hashValue = node.attributes.hashValue
          this.model.saltValue = node.attributes.saltValue
          if (node.attributes.spinCount) {
            this.model.spinCount = parseInt(node.attributes.spinCount, 10)
          }
        }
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

module.exports = SheetProtectionXform
