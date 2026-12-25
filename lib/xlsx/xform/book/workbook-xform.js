const _ = require('../../../utils/under-dash')

const colCache = require('../../../utils/col-cache')
const XmlStream = require('../../../utils/xml-stream')

const BaseXform = require('../base-xform')
const StaticXform = require('../static-xform')
const ListXform = require('../list-xform')
const StringXform = require('../simple/string-xform')
const DefinedNameXform = require('./defined-name-xform')
const SheetXform = require('./sheet-xform')
const WorkbookViewXform = require('./workbook-view-xform')
const WorkbookPropertiesXform = require('./workbook-properties-xform')
const WorkbookCalcPropertiesXform = require('./workbook-calc-properties-xform')
const WorkbookPivotCacheXform = require('./workbook-pivot-cache-xform')

// 'A1:B2' or 'S!A1:B2' as $A$1:$B$2, because LibreOffice ignores a range that isn't
// absolute, and one row or column, such as '1', as $1:$1
const toAbsolute = (range) => {
  const absolute = range
    .replace(/(^|:)[^:]*!|[\s$]/g, '$1')
    .toUpperCase()
    .replace(/[A-Z]+|\d+/g, '$$$&')
  return /^\$(\d+|[A-Z]+)$/.test(absolute)
    ? `${absolute}:${absolute}`
    : absolute
}

// earlier versions wrote $$A$1 for $A$1, and the space in 'A1: B2'
const repair = (range) => range.replace(/\$(?=\$)|\s/g, '')

// 'A1:B2' from S!$A$1:$B$2
const fromAbsolute = (range) => range.split('!').pop().replace(/\$/g, '')

// whether a text is a reference to cells, and not a formula
const isArea = (range) => {
  if (!colCache.isReference(range)) return false
  const { row, col, top = row, left = col } = colCache.decodeEx(range)
  return Boolean(top && left)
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
      externalReferences: new ListXform({
        tag: 'externalReferences',
        count: false,
        childXform: new StringXform({ tag: 'externalReference', attr: 'r:id' }),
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
      const name = `${sheet.name}`.replace(/'/g, "''")
      // the areas between && or commas, which a sheet name can have too
      const areas = (
        sheet.pageSetup?.printArea?.match(/('[^']*'|[^&,'])+/g) || []
      )
        .map(toAbsolute)
        .filter(Boolean)
      if (areas.length) {
        // Excel takes one name for all the areas of a sheet
        printAreas.push({
          name: '_xlnm.Print_Area',
          ranges: areas.map((area) => `'${name}'!${area}`),
          localSheetId: index,
        })
      }

      const titles = [
        sheet.pageSetup?.printTitlesColumn,
        sheet.pageSetup?.printTitlesRow,
      ]
        .map((title) => toAbsolute(title || ''))
        .filter(Boolean)
      if (titles.length) {
        printAreas.push({
          name: '_xlnm.Print_Titles',
          ranges: titles.map((title) => `'${name}'!${title}`),
          localSheetId: index,
        })
      }
      index++
    })
    // names of a removed sheet have no cells to refer to
    const sheetNames = new Set(
      model.sheets.map((sheet) => `${sheet.name}`.toLowerCase()),
    )
    const isThere = (range) => {
      const { sheetName = '' } = colCache.decodeEx(range)
      // First:Last stands for all the sheets from one to another, and [1]Sheet1 for one
      // in the first of the workbooks that this one has links to
      return (
        !sheetName ||
        model.externalLinks?.[/^\[(\d+)\]/.exec(sheetName)?.[1] - 1] ||
        sheetNames.has(sheetName.toLowerCase()) ||
        sheetName.split(':').every((name) => sheetNames.has(name.toLowerCase()))
      )
    }
    model.definedNames = (model.definedNames || [])
      .map((name) => ({ ...name, ranges: name.ranges.filter(isThere) }))
      .filter((name) => name.ranges.length)
      .concat(printAreas)

    // Excel repairs a workbook that opens with a sheet which was removed
    const getIndex = (i) => (i >= 0 && i < model.sheets.length ? i : undefined)
    // and a hidden one that it opens with is shown. (By default, that is the first one.)
    const isHidden = ({ state }) => /hidden/i.test(state)
    const visible = model.sheets.findIndex((sheet) => !isHidden(sheet))
    const getTab = (i) =>
      visible >= 0 && isHidden(model.sheets[parseInt(i, 10) || 0] || {})
        ? visible
        : i
    const views = model.views?.length || !getTab() ? model.views : [{}]
    model.views = views?.map?.((view) => ({
      ...view,
      firstSheet: getIndex(view.firstSheet),
      activeTab: getTab(getIndex(view.activeTab)),
    }))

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
    this.map.externalReferences.render(xmlStream, model.externalReferences)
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
          externalReferences: this.map.externalReferences.model,
          properties: this.map.workbookPr.model || {},
          views: this.map.bookViews.model,
          calcProperties: this.map.calcPr.model || {},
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
      // only once, as many sheets can share a target of any length
      const Target = rel.Target?.replace(/^(\s|(\.\.)?\/xl\/)+/, '')
      // (a sheet without a target has to fail below, not to be left out)
      const isRead = !Target || model.worksheetHash[`xl/${Target}`]
      map[rel.Id] = isRead ? { Target } : undefined
      return map
    }, Object.create(null))

    // reconcile sheet ids, rIds and names
    // (by position among all the sheets, which is what localSheetId counts)
    const worksheets = []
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

    // the tabs a view opens at are positions among all the sheets too, but
    // those that aren't worksheets are gone from here on
    // (counted once, as a small file can have thousands of views and sheets)
    let nBefore = 0
    const tabs = Array.from(worksheets, (sheet) =>
      sheet ? nBefore++ : nBefore,
    )
    const last = Math.max(nBefore - 1, 0)
    ;(model.views || []).forEach((view) => {
      ;['activeTab', 'firstSheet'].forEach((tab) => {
        if (view[tab]) view[tab] = Math.min(tabs[view[tab]] ?? last, last)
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
          const ranges = definedName.ranges
            .filter((range) => !/#REF!$/.test(range))
            .map(repair)
          // or it is a formula
          if (ranges.length && ranges.every(isArea)) {
            // earlier versions wrote a name for each area. With thousands of them,
            // join() would copy the areas before each time, but a template doesn't
            const { printArea } = worksheet.pageSetup
            const areas = ranges.map(fromAbsolute).join('&&')
            worksheet.pageSetup.printArea = printArea
              ? `${printArea}&&${areas}`
              : areas
          }
        }
      } else if (definedName.name === '_xlnm.Print_Titles') {
        worksheet = worksheets[definedName.localSheetId]
        if (worksheet) {
          if (!worksheet.pageSetup) {
            worksheet.pageSetup = {}
          }

          const rangeString = repair(definedName.ranges.join(','))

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
