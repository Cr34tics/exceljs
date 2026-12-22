const _ = require('../../../utils/under-dash')

const colCache = require('../../../utils/col-cache')
const XmlStream = require('../../../utils/xml-stream')

const Range = require('../../../doc/range')
const BaseXform = require('../base-xform')
const StaticXform = require('../static-xform')
const ListXform = require('../list-xform')
const DefinedNameXform = require('./defined-name-xform')
const SheetXform = require('./sheet-xform')
const WorkbookViewXform = require('./workbook-view-xform')
const WorkbookPropertiesXform = require('./workbook-properties-xform')
const WorkbookCalcPropertiesXform = require('./workbook-calc-properties-xform')
const WorkbookPivotCacheXform = require('./workbook-pivot-cache-xform')

// $1:$2 for 1:2, and $1:$1 for 1
const absolute = (range) => {
  const [from, to = from] = range.replace(/\$/g, '').split(':')
  return `$${from}:$${to}`
}

class WorkbookXform extends BaseXform {
  constructor() {
    super()

    this.map = {
      fileVersion: WorkbookXform.STATIC_XFORMS.fileVersion,
      workbookPr: new WorkbookPropertiesXform(),
      bookViews: new ListXform({
        tag: 'bookViews',
        count: false,
        childXform: new WorkbookViewXform(),
      }),
      sheets: new ListXform({
        tag: 'sheets',
        count: false,
        childXform: new SheetXform(),
      }),
      definedNames: new ListXform({
        tag: 'definedNames',
        count: false,
        childXform: new DefinedNameXform(),
      }),
      calcPr: new WorkbookCalcPropertiesXform(),
      pivotCaches: new ListXform({
        tag: 'pivotCaches',
        count: false,
        childXform: new WorkbookPivotCacheXform(),
      }),
    }
  }

  prepare(model) {
    model.sheets = model.worksheets

    // collate all the print areas from all of the sheets and add them to the defined names
    const printAreas = []
    let index = 0 // sheets is sparse array - calc index manually
    model.sheets.forEach((sheet) => {
      const sheetName = `'${sheet.name.replace(/'/g, "''")}'`
      if (sheet.pageSetup && sheet.pageSetup.printArea) {
        printAreas.push({
          name: '_xlnm.Print_Area',
          ranges: sheet.pageSetup.printArea
            .split(/&&|,/)
            .map(
              (area) =>
                `${sheetName}!${new Range(area.toUpperCase()).$shortRange}`,
            ),
          localSheetId: index,
        })
      }

      if (
        sheet.pageSetup &&
        (sheet.pageSetup.printTitlesRow || sheet.pageSetup.printTitlesColumn)
      ) {
        const ranges = []

        if (sheet.pageSetup.printTitlesColumn) {
          ranges.push(
            `${sheetName}!${absolute(sheet.pageSetup.printTitlesColumn)}`,
          )
        }

        if (sheet.pageSetup.printTitlesRow) {
          ranges.push(
            `${sheetName}!${absolute(sheet.pageSetup.printTitlesRow)}`,
          )
        }

        const definedName = {
          name: '_xlnm.Print_Titles',
          ranges,
          localSheetId: index,
        }

        printAreas.push(definedName)
      }
      index++
    })
    if (printAreas.length) {
      model.definedNames = model.definedNames.concat(printAreas)
    }

    ;(model.media || []).forEach((medium, i) => {
      // assign name
      medium.name = medium.type + (i + 1)
    })
  }

  render(xmlStream, model) {
    xmlStream.openXml(XmlStream.StdDocAttributes)
    xmlStream.openNode('workbook', WorkbookXform.WORKBOOK_ATTRIBUTES)

    this.map.fileVersion.render(xmlStream)
    this.map.workbookPr.render(xmlStream, model.properties)
    this.map.bookViews.render(xmlStream, model.views)
    this.map.sheets.render(xmlStream, model.sheets)
    this.map.definedNames.render(xmlStream, model.definedNames)
    this.map.calcPr.render(xmlStream, model.calcProperties)
    this.map.pivotCaches.render(xmlStream, model.pivotTables)

    xmlStream.closeNode()
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    switch (node.name) {
      case 'workbook':
        return true
      default:
        this.parser = this.map[node.name]
        if (this.parser) {
          this.parser.parseOpen(node)
        }
        return true
    }
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  parseClose(name) {
    if (this.parser) {
      if (!this.parser.parseClose(name)) {
        this.parser = undefined
      }
      return true
    }
    switch (name) {
      case 'workbook':
        this.model = {
          sheets: this.map.sheets.model,
          properties: this.map.workbookPr.model || {},
          views: this.map.bookViews.model,
          calcProperties: {},
        }
        if (this.map.definedNames.model) {
          this.model.definedNames = this.map.definedNames.model
        }

        return false
      default:
        // not quite sure how we get here!
        return true
    }
  }

  reconcile(model) {
    const rels = (model.workbookRels || []).reduce((map, rel) => {
      map[rel.Id] = rel
      return map
    }, {})

    // reconcile sheet ids, rIds and names
    const worksheets = [] // by place in the file, without those that are ignored
    let worksheet

    ;(model.sheets || []).forEach((sheet, index) => {
      const rel = rels[sheet.rId]
      if (!rel) {
        return
      }
      // if rel.Target start with `[space]/xl/` or `/xl/` , then it will be replaced with `''` and spliced behind `xl/`,
      // otherwise it will be spliced directly behind `xl/`. i.g.
      worksheet =
        model.worksheetHash[`xl/${rel.Target.replace(/^(\s|\/xl\/)+/, '')}`]
      // If there are "chartsheets" in the file, rel.Target will
      // come out as chartsheets/sheet1.xml or similar here, and
      // that won't be in model.worksheetHash.
      // As we don't have the infrastructure to support chartsheets,
      // we will ignore them for now:
      if (worksheet) {
        worksheet.name = sheet.name
        worksheet.id = sheet.id
        worksheet.state = sheet.state
        worksheets[index] = worksheet
      }
    })

    // the tabs are counted with the sheets that are ignored
    const nKept = worksheets.filter(Boolean).length
    ;(model.views || []).forEach((view) => {
      ;['activeTab', 'firstSheet'].forEach((name) => {
        if (view[name]) {
          const nBefore = worksheets.slice(0, view[name]).filter(Boolean).length
          view[name] = Math.max(0, Math.min(nBefore, nKept - 1))
        }
      })
    })

    // reconcile print areas
    const definedNames = []
    _.each(model.definedNames, (definedName) => {
      if (definedName.name === '_xlnm.Print_Area') {
        worksheet = worksheets[definedName.localSheetId]
        if (worksheet) {
          if (!worksheet.pageSetup) {
            worksheet.pageSetup = {}
          }
          const areas = definedName.ranges.map((range) => {
            if (!colCache.isReference(range)) return undefined
            const { dimensions, address, ...area } = colCache.decodeEx(range)
            const { row, col, top = row, left = col } = area
            return top && left && (dimensions || address)
          })
          // or it is a formula
          if (areas.length && areas.every(Boolean)) {
            // exceljs used to write a name for each area
            const { printArea } = worksheet.pageSetup
            const area = areas.join('&&')
            worksheet.pageSetup.printArea = printArea
              ? `${printArea}&&${area}`
              : area
          }
        }
      } else if (definedName.name === '_xlnm.Print_Titles') {
        worksheet = worksheets[definedName.localSheetId]
        if (worksheet) {
          if (!worksheet.pageSetup) {
            worksheet.pageSetup = {}
          }

          const rangeString = definedName.ranges.join(',')

          const dollarRegex = /\$/g

          const rowRangeRegex = /\$\d+:\$\d+/
          const rowRangeMatches = rangeString.match(rowRangeRegex)

          if (rowRangeMatches && rowRangeMatches.length) {
            const range = rowRangeMatches[0]
            worksheet.pageSetup.printTitlesRow = range.replace(dollarRegex, '')
          }

          const columnRangeRegex = /\$[A-Z]+:\$[A-Z]+/
          const columnRangeMatches = rangeString.match(columnRangeRegex)

          if (columnRangeMatches && columnRangeMatches.length) {
            const range = columnRangeMatches[0]
            worksheet.pageSetup.printTitlesColumn = range.replace(
              dollarRegex,
              '',
            )
          }
        }
      } else {
        definedNames.push(definedName)
      }
    })
    model.definedNames = definedNames

    // used by sheets to build their image models
    model.media.forEach((media, i) => {
      media.index = i
    })
  }
}

WorkbookXform.WORKBOOK_ATTRIBUTES = {
  xmlns: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'xmlns:r':
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'xmlns:mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'mc:Ignorable': 'x15',
  'xmlns:x15': 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main',
}
WorkbookXform.STATIC_XFORMS = {
  fileVersion: new StaticXform({
    tag: 'fileVersion',
    $: { appName: 'xl', lastEdited: 5, lowestEdited: 5, rupBuild: 9303 },
  }),
}

module.exports = WorkbookXform
