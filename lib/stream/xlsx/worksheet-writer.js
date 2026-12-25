const _ = require('../../utils/under-dash')

const RelType = require('../../xlsx/rel-type')

const colCache = require('../../utils/col-cache')
const checkSheetName = require('../../utils/check-sheet-name')
const Encryptor = require('../../utils/encryptor')
const Dimensions = require('../../doc/range')
const RangeSet = require('../../utils/range-set')
const StringBuf = require('../../utils/string-buf')

const Row = require('../../doc/row')
const Cell = require('../../doc/cell')
const Column = require('../../doc/column')

const SheetRelsWriter = require('./sheet-rels-writer')
const SheetCommentsWriter = require('./sheet-comments-writer')
const DataValidations = require('../../doc/data-validations')

const xmlBuffer = new StringBuf()

// ============================================================================================
// Xforms
const ListXform = require('../../xlsx/xform/list-xform')
const DataValidationsXform = require('../../xlsx/xform/sheet/data-validations-xform')
const SheetPropertiesXform = require('../../xlsx/xform/sheet/sheet-properties-xform')
const SheetFormatPropertiesXform = require('../../xlsx/xform/sheet/sheet-format-properties-xform')
const ColXform = require('../../xlsx/xform/sheet/col-xform')
const RowXform = require('../../xlsx/xform/sheet/row-xform')
const HyperlinkXform = require('../../xlsx/xform/sheet/hyperlink-xform')
const SheetViewXform = require('../../xlsx/xform/sheet/sheet-view-xform')
const SheetProtectionXform = require('../../xlsx/xform/sheet/sheet-protection-xform')
const PageMarginsXform = require('../../xlsx/xform/sheet/page-margins-xform')
const PageSetupXform = require('../../xlsx/xform/sheet/page-setup-xform')
const AutoFilterXform = require('../../xlsx/xform/sheet/auto-filter-xform')
const PictureXform = require('../../xlsx/xform/sheet/picture-xform')
const ConditionalFormattingsXform = require('../../xlsx/xform/sheet/cf/conditional-formattings-xform')
const HeaderFooterXform = require('../../xlsx/xform/sheet/header-footer-xform')
const ExtLstXform = require('../../xlsx/xform/sheet/ext-lst-xform')
const RowBreaksXform = require('../../xlsx/xform/sheet/row-breaks-xform')
const ColBreaksXform = require('../../xlsx/xform/sheet/col-breaks-xform')
const PrintOptionsXform = require('../../xlsx/xform/sheet/print-options-xform')

// since prepare and render are functional, we can use singletons
const xform = {
  dataValidations: new DataValidationsXform(),
  sheetProperties: new SheetPropertiesXform(),
  sheetFormatProperties: new SheetFormatPropertiesXform(),
  columns: new ListXform({
    tag: 'cols',
    length: false,
    childXform: new ColXform(),
  }),
  row: new RowXform(),
  hyperlinks: new ListXform({
    tag: 'hyperlinks',
    length: false,
    childXform: new HyperlinkXform(),
  }),
  sheetViews: new ListXform({
    tag: 'sheetViews',
    length: false,
    childXform: new SheetViewXform(),
  }),
  sheetProtection: new SheetProtectionXform(),
  pageMargins: new PageMarginsXform(),
  pageSeteup: new PageSetupXform(),
  autoFilter: new AutoFilterXform(),
  picture: new PictureXform(),
  conditionalFormattings: new ConditionalFormattingsXform(),
  headerFooter: new HeaderFooterXform(),
  extLst: new ExtLstXform(),
  rowBreaks: new RowBreaksXform(),
  colBreaks: new ColBreaksXform(),
  printOptions: new PrintOptionsXform(),
}

// ============================================================================================

class WorksheetWriter {
  constructor(options) {
    // in a workbook, each sheet will have a number
    this.id = options.id

    // and a name
    this._name = options.name || `Sheet${this.id}`

    // add a state
    this.state = options.state || 'visible'

    // rows are stored here while they need to be worked on.
    // when they are committed, they will be deleted.
    this._rows = []

    // column definitions
    this._columns = null

    // column keys (addRow convenience): key ==> this._columns index
    this._keys = {}

    // keep a record of all merges
    this._merges = new RangeSet()

    // keep record of all hyperlinks
    this._sheetRelsWriter = new SheetRelsWriter(options)

    this._sheetCommentsWriter = new SheetCommentsWriter(
      this,
      this._sheetRelsWriter,
      options,
    )

    // keep a record of dimensions
    this._dimensions = new Dimensions()

    // first uncommitted row
    this._rowZero = 1

    // committed flag
    this.committed = false

    // for data validations
    this.dataValidations = new DataValidations()

    // for sharing formulae, see WorkSheetXform.prepare()
    this._formulae = Object.create(null)
    this._siFormulae = 0

    // keep a record of conditionalFormattings
    this.conditionalFormatting = []

    // keep a record of all row and column pageBreaks
    this.rowBreaks = []
    this.colBreaks = []

    // for default row height, outline levels, etc
    this.properties = Object.assign(
      {},
      {
        defaultRowHeight: 15,
        dyDescent: 55,
        outlineLevelCol: 0,
        outlineLevelRow: 0,
      },
      options.properties,
    )

    this.headerFooter = Object.assign(
      {},
      {
        differentFirst: false,
        differentOddEven: false,
        oddHeader: null,
        oddFooter: null,
        evenHeader: null,
        evenFooter: null,
        firstHeader: null,
        firstFooter: null,
      },
      options.headerFooter,
    )

    // for all things printing
    this.pageSetup = Object.assign(
      {},
      {
        margins: {
          left: 0.7,
          right: 0.7,
          top: 0.75,
          bottom: 0.75,
          header: 0.3,
          footer: 0.3,
        },
        orientation: 'portrait',
        horizontalDpi: 4294967295,
        verticalDpi: 4294967295,
        fitToPage: !!(
          options.pageSetup &&
          (options.pageSetup.fitToWidth || options.pageSetup.fitToHeight) &&
          !options.pageSetup.scale
        ),
        pageOrder: 'downThenOver',
        blackAndWhite: false,
        draft: false,
        cellComments: 'None',
        errors: 'displayed',
        scale: 100,
        fitToWidth: 1,
        fitToHeight: 1,
        paperSize: undefined,
        showRowColHeaders: false,
        showGridLines: false,
        horizontalCentered: false,
        verticalCentered: false,
        rowBreaks: null,
        colBreaks: null,
      },
      options.pageSetup,
    )

    // using shared strings creates a smaller xlsx file but may use more memory
    this.useSharedStrings = options.useSharedStrings || false

    this._workbook = options.workbook

    this.hasComments = false

    // views
    this._views = options.views || []

    // auto filter
    this.autoFilter = options.autoFilter || null

    this._media = []

    // worksheet protection
    this.sheetProtection = null

    // start writing to stream now
    this._writeOpenWorksheet()

    this.startedData = false
  }

  get workbook() {
    return this._workbook
  }

  get name() {
    return this._name
  }

  set name(name) {
    const { _worksheets: worksheets, definedNames } = this._workbook
    const newName = checkSheetName(
      name,
      this.id,
      worksheets.filter((worksheet) => worksheet && worksheet !== this),
    )
    definedNames.moveSheet(this._name, newName)
    this._name = newName
  }

  get stream() {
    if (!this._stream) {
      this._stream = this._workbook._openStream(
        `/xl/worksheets/sheet${this.id}.xml`,
      )

      // pause stream to prevent 'data' events
      this._stream.pause()
    }
    return this._stream
  }

  // destroy - not a valid operation for a streaming writer
  // even though some streamers might be able to, it's a bad idea.
  destroy() {
    throw new Error('Invalid Operation: destroy')
  }

  commit() {
    if (this.committed) {
      return
    }
    // commit all rows
    this._rows.forEach((cRow) => {
      if (cRow) {
        // write the row to the stream
        this._writeRow(cRow)
      }
    })

    // we _cannot_ accept new rows from now on
    this._rows = null

    if (!this.startedData) {
      this._writeOpenSheetData()
    }
    this._writeCloseSheetData()
    // Excel wants all of these in the order of the format
    this._writeSheetProtection()
    this._writeAutoFilter()
    this._writeMergeCells()

    // for some reason, Excel can't handle dimensions at the bottom of the file
    // this._writeDimensions();

    this._writeConditionalFormatting()
    this._writeDataValidations()
    this._writeHyperlinks()
    this._writePrintOptions()
    this._writePageMargins()
    this._writePageSetup()
    this._writeHeaderFooter()
    this._writeRowBreaks()
    this._writeColBreaks()

    // Legacy Data tag for comments
    this._writeLegacyData()
    this._writeBackground()

    this._writeCloseWorksheet()
    // signal end of stream to workbook
    this.stream.end()

    this._sheetCommentsWriter.commit()
    // also commit the hyperlinks if any
    this._sheetRelsWriter.commit()

    this.committed = true
  }

  // return the current dimensions of the writer
  get dimensions() {
    return this._dimensions
  }

  get views() {
    return this._views
  }

  // =========================================================================
  // Columns

  // get the current columns array.
  get columns() {
    return this._columns
  }

  // set the columns from an array of column definitions.
  // Note: any headers defined will overwrite existing values.
  set columns(value) {
    // calculate max header row count
    this._headerRowCount = value.reduce((pv, cv) => {
      const headerCount =
        (cv.header && 1) || (cv.headers && cv.headers.length) || 0
      return Math.max(pv, headerCount)
    }, 0)

    // construct Column objects
    let count = 1
    const keys = this._keys
    this._keys = {}
    const columns = (this._columns = [])
    value.forEach((defn) => {
      const column = new Column(this, count++, false)
      columns.push(column)
      column.defn = defn
    })
    Column.keepKeys(this, keys)
  }

  getColumnKey(key) {
    return _.own(this._keys, key)
  }

  setColumnKey(key, value) {
    // (it would become the prototype of the other keys)
    if (key !== '__proto__') this._keys[key] = value
  }

  deleteColumnKey(key) {
    delete this._keys[key]
  }

  eachColumnKey(f) {
    _.each(this._keys, f)
  }

  // get a single column by col number. If it doesn't exist, it and any gaps before it
  // are created.
  getColumn(c) {
    if (typeof c === 'string') {
      // if it matches a key'd column, return that
      const col = _.own(this._keys, c)
      if (col) return col

      // otherwise, assume letter
      c = colCache.l2n(c)
    }
    if (!this._columns) {
      this._columns = []
    }
    if (c > this._columns.length) {
      let n = this._columns.length + 1
      while (n <= c) {
        this._columns.push(new Column(this, n++))
      }
    }
    return this._columns[c - 1]
  }

  // =========================================================================
  // Rows
  get _nextRow() {
    return this._rowZero + this._rows.length
  }

  // iterate over every uncommitted row in the worksheet, including maybe empty rows
  eachRow(options, iteratee) {
    if (!iteratee) {
      iteratee = options
      options = undefined
    }
    if (options && options.includeEmpty) {
      const n = this._nextRow
      for (let i = this._rowZero; i < n; i++) {
        iteratee(this.getRow(i), i)
      }
    } else {
      this._rows.forEach((row) => {
        if (row.hasValues) {
          iteratee(row, row.number)
        }
      })
    }
  }

  _commitRow(cRow) {
    // since rows must be written in order, we commit all rows up till and including cRow,
    // or none if it has been committed before
    const last = cRow.number - this._rowZero
    if (last < 0) return
    let count = 0
    try {
      _.eachItem(
        this._rows,
        (row, index) => {
          count = index + 1
          this._rows[index] = undefined
          this._writeRow(row)
        },
        0,
        last,
      )
    } finally {
      // all at once, because each time moves the rows behind them
      this._rows.splice(0, count)
      this._rowZero += count
    }
  }

  get lastRow() {
    // returns last uncommitted row
    if (this._rows.length) {
      return this._rows[this._rows.length - 1]
    }
    return undefined
  }

  // find a row (if exists) by row number
  findRow(rowNumber) {
    const index = rowNumber - this._rowZero
    return this._rows[index]
  }

  getRow(rowNumber) {
    const index = rowNumber - this._rowZero

    // may fail if rows have been comitted
    if (index < 0) {
      throw new Error('Out of bounds: this row has been committed')
    }
    return (
      this._rows[index] ||
      _.setItem(this._rows, index, new Row(this, rowNumber))
    )
  }

  addRow(value) {
    const row = new Row(this, this._nextRow)
    _.setItem(this._rows, row.number - this._rowZero, row)
    row.values = value
    return row
  }

  // ================================================================================
  // Cells

  // returns the cell at [r,c] or address given by r. If not found, return undefined
  findCell(r, c) {
    const address = colCache.getAddress(r, c)
    const row = this.findRow(address.row)
    return row ? row.findCell(address.col) : undefined
  }

  // return the cell at [r,c] or address given by r. If not found, create a new one.
  getCell(r, c) {
    const address = colCache.getAddress(r, c)
    const row = this.getRow(address.row)
    return row.getCellEx(address)
  }

  mergeCells(...cells) {
    // may fail if rows have been comitted
    const dimensions = new Dimensions(cells)

    // check cells aren't already merged
    if (this._merges.touching(dimensions).length) {
      throw new Error('Cannot merge already merged cells')
    }

    // apply merge
    const master = this.getCell(dimensions.top, dimensions.left)
    // whole columns only have the rows that are there, so that more can follow
    const isWholeColumns =
      dimensions.isBig && dimensions.bottom === colCache.MAX_ROW
    const bottom = isWholeColumns ? this._nextRow - 1 : dimensions.bottom
    for (let i = dimensions.top; i <= bottom; i++) {
      for (let j = dimensions.left; j <= dimensions.right; j++) {
        if (i > dimensions.top || j > dimensions.left) {
          this.getCell(i, j).merge(master)
        }
      }
    }

    // index merge, unless it is of one cell, which Excel doesn't have
    if (dimensions.count > 1) this._merges.add(dimensions)
  }

  // change where a merge of one row ends
  _resizeMerge(master, right) {
    const merge = this._merges.find(master)
    if (!merge) return
    this._merges.delete(merge)
    const { row, col } = master
    if (right > col) this._merges.add(new Dimensions(row, col, row, right))
  }

  // ===========================================================================
  // Conditional Formatting
  addConditionalFormatting(cf) {
    this.conditionalFormatting.push(cf)
  }

  removeConditionalFormatting(filter) {
    if (typeof filter === 'number') {
      this.conditionalFormatting.splice(filter, 1)
    } else if (typeof filter === 'function') {
      this.conditionalFormatting = this.conditionalFormatting.filter(filter)
    } else {
      this.conditionalFormatting = []
    }
  }

  // =========================================================================

  addBackgroundImage(imageId) {
    this._background = {
      imageId,
    }
  }

  getBackgroundImageId() {
    return this._background && this._background.imageId
  }

  // =========================================================================
  // Worksheet Protection
  protect(password, options) {
    // TODO: make this function truly async
    // perhaps marshal to worker thread or something
    return new Promise((resolve) => {
      // force spinCount to be integer >= 0
      const spinCount = Number.isFinite(options?.spinCount)
        ? Math.round(Math.max(0, options.spinCount))
        : 100000
      this.sheetProtection = Object.assign({ sheet: true }, options)
      if (password) {
        // it takes the place of the one in the options of a loaded sheet
        delete this.sheetProtection.passwordHash
        this.sheetProtection.algorithmName = 'SHA-512'
        this.sheetProtection.saltValue =
          Encryptor.randomBytes(16).toString('base64')
        this.sheetProtection.spinCount = spinCount
        this.sheetProtection.hashValue = Encryptor.convertPasswordToHash(
          password,
          'SHA512',
          this.sheetProtection.saltValue,
          this.sheetProtection.spinCount,
        )
      } else if (!this.sheetProtection.hashValue) {
        delete this.sheetProtection.spinCount
      } else if ('spinCount' in options) {
        this.sheetProtection.spinCount = spinCount
      }
      resolve()
    })
  }

  unprotect() {
    this.sheetProtection = null
  }

  // ================================================================================

  _write(text) {
    xmlBuffer.reset()
    xmlBuffer.addText(text)
    this.stream.write(xmlBuffer)
  }

  _writeSheetProperties(xmlBuf, properties, pageSetup) {
    const sheetPropertiesModel = {
      outlineProperties: properties && properties.outlineProperties,
      tabColor: properties && properties.tabColor,
      pageSetup:
        pageSetup && pageSetup.fitToPage
          ? {
              fitToPage: pageSetup.fitToPage,
            }
          : undefined,
    }

    xmlBuf.addText(xform.sheetProperties.toXml(sheetPropertiesModel))
  }

  _writeSheetFormatProperties(xmlBuf, properties) {
    const sheetFormatPropertiesModel = properties
      ? {
          baseColWidth: properties.baseColWidth,
          defaultRowHeight: properties.defaultRowHeight,
          dyDescent: properties.dyDescent,
          outlineLevelCol: properties.outlineLevelCol,
          outlineLevelRow: properties.outlineLevelRow,
        }
      : undefined
    if (properties.defaultColWidth) {
      sheetFormatPropertiesModel.defaultColWidth = properties.defaultColWidth
    }

    xmlBuf.addText(
      xform.sheetFormatProperties.toXml(sheetFormatPropertiesModel),
    )
  }

  _writeOpenWorksheet() {
    xmlBuffer.reset()

    xmlBuffer.addText('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
    xmlBuffer.addText(
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
        ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' +
        ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"' +
        ' mc:Ignorable="x14ac"' +
        ' xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac">',
    )

    this._writeSheetProperties(xmlBuffer, this.properties, this.pageSetup)

    xmlBuffer.addText(xform.sheetViews.toXml(this.views))

    this._writeSheetFormatProperties(xmlBuffer, this.properties)

    this.stream.write(xmlBuffer)
  }

  _writeColumns() {
    const cols = Column.toModel(this.columns)
    if (cols) {
      this._workbook.styles.startRow()
      xform.columns.prepare(cols, { styles: this._workbook.styles })
      this.stream.write(xform.columns.toXml(cols))
    }
  }

  _writeOpenSheetData() {
    this._writeColumns()
    this._write('<sheetData>')
  }

  _writeRow(row) {
    if (!this.startedData) {
      this._writeOpenSheetData()
      this.startedData = true
    }
    this._workbook.styles.startRow()

    const model = Cell.forSave(() => row.model)
    if (model) {
      const options = {
        styles: this._workbook.styles,
        sharedStrings: this.useSharedStrings
          ? this._workbook.sharedStrings
          : undefined,
        hyperlinks: this._sheetRelsWriter.hyperlinksProxy,
        // (those of mergeCells() are written)
        merges: { add() {} },
        formulae: this._formulae,
        siFormulae: this._siFormulae,
        masters: new Map(),
        // in a written row a formula can't become shared or get a larger range
        isFinal: (master, address) =>
          (master.si === undefined || !master.range.contains(address)) &&
          colCache.decodeAddress(master.address).row !== row.number,
        comments: [],
      }
      xform.row.prepare(model, options)
      this._siFormulae = options.siFormulae
      this.stream.write(xform.row.toXml(model))

      if (options.comments.length) {
        this.hasComments = true
        this._sheetCommentsWriter.addComments(options.comments)
      }
    }
  }

  _writeCloseSheetData() {
    this._write('</sheetData>')
  }

  _writeMergeCells() {
    if (this._merges.size) {
      xmlBuffer.reset()
      xmlBuffer.addText(`<mergeCells count="${this._merges.size}">`)
      this._merges.forEach((merge) => {
        xmlBuffer.addText(`<mergeCell ref="${merge.tl}:${merge.br}"/>`)
      })
      xmlBuffer.addText('</mergeCells>')

      this.stream.write(xmlBuffer)
    }
  }

  _writeHyperlinks() {
    this.stream.write(xform.hyperlinks.toXml(this._sheetRelsWriter._hyperlinks))
  }

  _writeConditionalFormatting() {
    const options = {
      styles: this._workbook.styles,
    }
    // (copies, as two ranges can have the same rule)
    this.conditionalFormatting = this.conditionalFormatting.map(
      ({ ref, rules }) => ({ ref, rules: rules.map(_.plainCopy) }),
    )
    xform.conditionalFormattings.prepare(this.conditionalFormatting, options)
    // (gives a rule the id that connects its two parts)
    xform.extLst.prepare(
      { conditionalFormattings: this.conditionalFormatting },
      options,
    )
    this.stream.write(
      xform.conditionalFormattings.toXml(this.conditionalFormatting),
    )
  }

  _writeRowBreaks() {
    this.stream.write(xform.rowBreaks.toXml(this.rowBreaks))
  }

  _writeColBreaks() {
    this.stream.write(xform.colBreaks.toXml(this.colBreaks))
  }

  _writePrintOptions() {
    this.stream.write(
      xform.printOptions.toXml({
        showRowColHeaders: this.pageSetup.showRowColHeaders,
        showGridLines: this.pageSetup.showGridLines,
        horizontalCentered: this.pageSetup.horizontalCentered,
        verticalCentered: this.pageSetup.verticalCentered,
      }),
    )
  }

  _writeDataValidations() {
    this.stream.write(xform.dataValidations.toXml(this.dataValidations.model))
  }

  _writeSheetProtection() {
    this.stream.write(xform.sheetProtection.toXml(this.sheetProtection))
  }

  _writePageMargins() {
    this.stream.write(xform.pageMargins.toXml(this.pageSetup.margins))
  }

  _writePageSetup() {
    this.stream.write(xform.pageSeteup.toXml(this.pageSetup))
  }

  _writeHeaderFooter() {
    this.stream.write(xform.headerFooter.toXml(this.headerFooter))
  }

  _writeAutoFilter() {
    this.stream.write(xform.autoFilter.toXml(this.autoFilter))
  }

  _writeBackground() {
    if (this._background) {
      if (this._background.imageId !== undefined) {
        const image = this._workbook.getImage(this._background.imageId)
        const pictureId = this._sheetRelsWriter.addMedia({
          Target: `../media/${image.name}`,
          Type: RelType.Image,
        })

        this._background = {
          ...this._background,
          rId: pictureId,
        }
      }
      this.stream.write(xform.picture.toXml({ rId: this._background.rId }))
    }
  }

  _writeLegacyData() {
    if (this.hasComments) {
      xmlBuffer.reset()
      xmlBuffer.addText(
        `<legacyDrawing r:id="${this._sheetCommentsWriter.vmlRelId}"/>`,
      )
      this.stream.write(xmlBuffer)
    }
  }

  _writeDimensions() {
    // for some reason, Excel can't handle dimensions at the bottom of the file
    // and we don't know the dimensions until the commit, so don't write them.
    // this._write('<dimension ref="' + this._dimensions + '"/>');
  }

  _writeCloseWorksheet() {
    // (the last element of a sheet)
    this.stream.write(
      xform.extLst.toXml({
        conditionalFormattings: this.conditionalFormatting,
      }),
    )
    this._write('</worksheet>')
  }
}

module.exports = WorksheetWriter
