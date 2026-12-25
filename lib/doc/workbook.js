'use strict'

const _ = require('../utils/under-dash')
const Worksheet = require('./worksheet')
const DefinedNames = require('./defined-names')
const utils = require('../utils/utils')
const XLSX = require('../xlsx/xlsx')
const CSV = require('../csv/csv')

// Workbook requirements
//  Load and Save from file and stream
//  Access/Add/Delete individual worksheets
//  Manage String table, Hyperlink table, etc.
//  Manage scaffolding for contained objects to write to/read from

class Workbook {
  constructor() {
    _.tag(this)
    this.category = ''
    this.company = ''
    this.created = new Date()
    this.description = ''
    this.keywords = ''
    this.manager = ''
    this.modified = this.created
    this.properties = {}
    this.calcProperties = {}
    this._worksheets = []
    this.subject = ''
    this.title = ''
    this.views = []
    this.media = []
    this.pivotTables = []
    this._definedNames = new DefinedNames()
  }

  get xlsx() {
    if (!this._xlsx) this._xlsx = new XLSX(this)
    return this._xlsx
  }

  get csv() {
    if (!this._csv) this._csv = new CSV(this)
    return this._csv
  }

  get nextId() {
    // find the next unique spot to add worksheet
    for (let i = 1; i < this._worksheets.length; i++) {
      if (!this._worksheets[i]) {
        return i
      }
    }
    return this._worksheets.length || 1
  }

  addWorksheet(name, options) {
    const id = this.nextId

    // if options is a color, call it tabColor (and signal deprecated message)
    if (options) {
      if (typeof options === 'string') {
        // eslint-disable-next-line no-console
        console.trace(
          'tabColor argument is now deprecated. Please use workbook.addWorksheet(name, {properties: { tabColor: { argb: "rbg value" } }',
        )
        options = {
          properties: {
            tabColor: { argb: options },
          },
        }
      } else if (options.argb || options.theme || options.indexed) {
        // eslint-disable-next-line no-console
        console.trace(
          'tabColor argument is now deprecated. Please use workbook.addWorksheet(name, {properties: { tabColor: { ... } }',
        )
        options = {
          properties: {
            tabColor: options,
          },
        }
      }
    }

    const lastOrderNo = this._sheets.reduce(
      (acc, ws) => (ws.orderNo > acc ? ws.orderNo : acc),
      0,
    )
    const worksheetOptions = Object.assign({}, options, {
      id,
      name,
      orderNo: lastOrderNo + 1,
      workbook: this,
    })

    const worksheet = new Worksheet(worksheetOptions)

    this._worksheets[id] = worksheet
    return worksheet
  }

  removeWorksheetEx(worksheet) {
    // another sheet can have its id by now
    if (_.isSame(this._worksheets[worksheet.id], worksheet)) {
      delete this._worksheets[worksheet.id]
    }
    const isOn = (ws, pivotTable) =>
      ws.pivotTables.some((other) => _.isSame(other, pivotTable))
    // (a copy of the sheet has the same ones)
    this.pivotTables = this.pivotTables.filter(
      (pivotTable) =>
        !isOn(worksheet, pivotTable) ||
        this.worksheets.some((ws) => isOn(ws, pivotTable)),
    )
  }

  removeWorksheet(id) {
    const worksheet = this.getWorksheet(id)
    if (worksheet) {
      worksheet.destroy()
    }
  }

  getWorksheet(id) {
    if (id === undefined) {
      return this._sheets[0]
    }
    if (typeof id === 'number') {
      return this._worksheets[id]
    }
    if (typeof id === 'string') {
      return this._sheets.find((worksheet) => worksheet.name === id)
    }
    return undefined
  }

  // _worksheets is sparse, and an id from a file can be huge: never walk its length.
  // (A program can also have set one to undefined.)
  get _sheets() {
    return Object.values(this._worksheets).filter(Boolean)
  }

  get worksheets() {
    return this._sheets.sort((a, b) => a.orderNo - b.orderNo)
  }

  eachSheet(iteratee) {
    this.worksheets.forEach((sheet) => {
      iteratee(sheet, sheet.id)
    })
  }

  get definedNames() {
    return this._definedNames
  }

  clearThemes() {
    // Note: themes are not an exposed feature, meddle at your peril!
    this._themes = undefined
  }

  addImage(image) {
    const id = this.media.length
    this.media.push(
      Object.assign({}, image, {
        type: 'image',
        extension: utils.imageExtension(image.extension),
      }),
    )
    return id
  }

  getImage(id) {
    return _.own(this.media, id)
  }

  get model() {
    const worksheets = this.worksheets.map((worksheet) => worksheet.model)
    return {
      creator: this.creator || 'Unknown',
      lastModifiedBy: this.lastModifiedBy || 'Unknown',
      lastPrinted: this.lastPrinted,
      created: this.created,
      modified: this.modified,
      properties: this.properties,
      worksheets,
      sheets: [...worksheets],
      definedNames: this._definedNames.model,
      views: this.views,
      company: this.company,
      manager: this.manager,
      title: this.title,
      subject: this.subject,
      keywords: this.keywords,
      category: this.category,
      description: this.description,
      language: this.language,
      revision: this.revision,
      contentStatus: this.contentStatus,
      themes: this._themes,
      themeRels: this._themeRels,
      defaultStyle: this._defaultStyle,
      normalStyle: this._normalStyle,
      externalLinks: this._externalLinks,
      media: this.media,
      pivotTables: this.pivotTables,
      calcProperties: this.calcProperties,
    }
  }

  set model(value) {
    this.creator = value.creator
    this.lastModifiedBy = value.lastModifiedBy
    this.lastPrinted = value.lastPrinted
    this.created = value.created
    this.modified = value.modified
    this.company = value.company
    this.manager = value.manager
    this.title = value.title
    this.subject = value.subject
    this.keywords = value.keywords
    this.category = value.category
    this.description = value.description
    this.language = value.language
    this.revision = value.revision
    this.contentStatus = value.contentStatus

    // (first, as this can be the model of this workbook. A sheet that is gone can have had
    // the id of another one.)
    const pivotTables = value.pivotTables || []
    const areThere = pivotTables.map(({ sourceSheet }) =>
      _.isSame(sourceSheet.workbook._worksheets[sourceSheet.id], sourceSheet),
    )

    // copies, as the model can be that of another workbook
    this.properties = _.copy(value.properties || {})
    this.calcProperties = _.copy(value.calcProperties || {})
    this._worksheets = []
    // counts the cells that all ranges get, a file has started with its validations
    const { made = { cells: 0 } } = value
    const names = new Set()
    value.worksheets.forEach((worksheetModel) => {
      const { id: sheetId, name, state } = worksheetModel
      // skip a sheet that workbook.xml doesn't list, or lists without a usable id
      if (!/^\d+$/.test(sheetId)) return
      // two sheets in a file can have the same id
      const id = this._worksheets[sheetId] ? this.nextId : sheetId
      const orderNo =
        value.sheets &&
        value.sheets.findIndex((ws) => ws.id === sheetId && ws.name === name)
      // a sheet keeps the name of its file, also one that a new sheet can't have
      const isKept =
        value.made ||
        (Worksheet.originOf(worksheetModel).name === name &&
          !names.has(`${name}`.toLowerCase()))
      const worksheet = (this._worksheets[id] = new Worksheet({
        id,
        name,
        orderNo,
        state,
        isLoaded: isKept,
        workbook: this,
      }))
      names.add(worksheet.name.toLowerCase())
      worksheet.model = {
        ...worksheetModel,
        name: worksheet.name,
        made,
        isLoaded: !!value.made,
      }
    })

    this._definedNames._setModel(value.definedNames, made)
    this.views = _.copy(value.views || [])
    this._themes = value.themes
    this._themeRels = value.themeRels
    this._defaultStyle = value.defaultStyle
    this._normalStyle = value.normalStyle
    this._externalLinks = value.externalLinks
    // (a save puts names in them)
    this.media = _.copy(value.media || [], 2)
    // copies, which read the copies of their sheets
    this.pivotTables = pivotTables.map((pivotTable, i) => {
      let { sourceSheet } = pivotTable
      if (areThere[i]) {
        const { id, name } = sourceSheet
        sourceSheet =
          this.getWorksheet(name) || this._worksheets[id] || sourceSheet
      }
      const copy = _.tag({ ...pivotTable, sourceSheet })
      this._sheets.forEach((worksheet) => {
        worksheet.pivotTables = worksheet.pivotTables.map((other) =>
          _.isSame(other, pivotTable) ? copy : other,
        )
      })
      return copy
    })
  }
}

module.exports = Workbook
