const fs = require('fs')
const { unzipSync } = require('fflate')
const { PassThrough } = require('stream')
const ZipStream = require('../utils/zip-stream')
const StreamBuf = require('../utils/stream-buf')

const _ = require('../utils/under-dash')
const utils = require('../utils/utils')
const XmlStream = require('../utils/xml-stream')
const { bufferToString } = require('../utils/browser-buffer-decode')

const StylesXform = require('./xform/style/styles-xform')

const CoreXform = require('./xform/core/core-xform')
const SharedStringsXform = require('./xform/strings/shared-strings-xform')
const RelationshipsXform = require('./xform/core/relationships-xform')
const ContentTypesXform = require('./xform/core/content-types-xform')
const AppXform = require('./xform/core/app-xform')
const WorkbookXform = require('./xform/book/workbook-xform')
const WorksheetXform = require('./xform/sheet/worksheet-xform')
const DrawingXform = require('./xform/drawing/drawing-xform')
const TableXform = require('./xform/table/table-xform')
const PivotCacheRecordsXform = require('./xform/pivot-table/pivot-cache-records-xform')
const PivotCacheDefinitionXform = require('./xform/pivot-table/pivot-cache-definition-xform')
const PivotTableXform = require('./xform/pivot-table/pivot-table-xform')
const CommentsXform = require('./xform/comment/comments-xform')
const VmlNotesXform = require('./xform/comment/vml-notes-xform')

const theme1Xml = require('./xml/theme1')

function fsReadFileAsync(filename, options) {
  return new Promise((resolve, reject) => {
    fs.readFile(filename, options, (error, data) => {
      if (error) {
        reject(error)
      } else {
        resolve(data)
      }
    })
  })
}

const lower = (text) => `${text}`.toLowerCase()

// A workbook can't have two tables with the same name, but a copied sheet has the
// tables of the other one. They get another name in the file, also in the formulas of
// their sheet.
function renameTables(worksheet, taken, reserved) {
  const names = new Map()
  worksheet.tables.forEach((table) => {
    const { name, displayName = name } = table
    let newName = displayName
    if (taken.has(lower(name)) || taken.has(lower(displayName))) {
      const base = lower(displayName)
      let n = taken.get(base) || 1
      do {
        newName = `${displayName}_${++n}`
      } while (taken.has(lower(newName)) || reserved.has(lower(newName)))
      taken.set(base, n)
      names.set(base, newName)
      Object.assign(table, { name: newName, displayName: newName })
    }
    // (the last number that was tried for this name)
    ;[table.name, newName].forEach((key) => {
      if (!taken.has(lower(key))) taken.set(lower(key), 1)
    })
  })
  if (!names.size) return

  const rename = (item, key) => {
    const formula = item[key]
    if (typeof formula !== 'string') return item
    // texts, names of sheets, names of columns, and other names
    const pattern =
      /"[^"]*"|'[^']*'|\[(?:'[^]|[^'[\]])*|[\p{L}_\\][\p{L}\p{N}_.\\]*/gu
    const text = formula.replace(pattern, (part, offset) => {
      // or it is a function, a sheet, or a name of another sheet
      const isOther =
        /^\s*[(!:]/.test(formula.slice(offset + part.length)) ||
        formula[offset - 1] === '!'
      return (!isOther && names.get(lower(part))) || part
    })
    return { ...item, [key]: text }
  }
  worksheet.rows = worksheet.rows.map((row) => ({
    ...row,
    cells: row.cells.map((cell) => rename(cell, 'formula')),
  }))
  worksheet.tables.forEach((table) => {
    table.columns.forEach((column) => {
      ;['totalsRowFormula', 'calculatedColumnFormula'].forEach((key) => {
        if (column[key]) column[key] = rename(column, key)[key]
      })
    })
  })
}

class XLSX {
  constructor(workbook) {
    this.workbook = workbook
  }

  // ===============================================================================
  // Workbook
  // =========================================================================
  // Read

  async readFile(filename, options) {
    if (!(await utils.fs.exists(filename))) {
      throw new Error(`File not found: ${filename}`)
    }
    const stream = fs.createReadStream(filename)
    try {
      const workbook = await this.read(stream, options)
      stream.close()
      return workbook
    } catch (error) {
      stream.close()
      throw error
    }
  }

  parseRels(stream) {
    const xform = new RelationshipsXform()
    return xform.parseStream(stream)
  }

  parseWorkbook(stream) {
    const xform = new WorkbookXform()
    return xform.parseStream(stream)
  }

  parseSharedStrings(stream) {
    const xform = new SharedStringsXform()
    return xform.parseStream(stream)
  }

  reconcile(model, options) {
    const workbookXform = new WorkbookXform()
    const worksheetXform = new WorksheetXform(options)
    const drawingXform = new DrawingXform()
    const tableXform = new TableXform()

    workbookXform.reconcile(model)

    // reconcile drawings with their rels
    const drawingOptions = {
      media: model.media,
      mediaIndex: model.mediaIndex,
    }
    Object.keys(model.drawings).forEach((name) => {
      const drawing = model.drawings[name]
      const drawingRel = model.drawingRels[name]
      if (drawingRel) {
        drawingOptions.rels = drawingRel.reduce((o, rel) => {
          o[rel.Id] = rel
          return o
        }, Object.create(null))
        ;(drawing.anchors || []).forEach((anchor) => {
          const hyperlinks = anchor.picture && anchor.picture.hyperlinks
          if (hyperlinks && drawingOptions.rels[hyperlinks.rId]) {
            hyperlinks.hyperlink = drawingOptions.rels[hyperlinks.rId].Target
            delete hyperlinks.rId
          }
        })
        drawingXform.reconcile(drawing, drawingOptions)
      }
    })

    // a save gives the pictures other names
    Object.values(model.themeRels)
      .flat()
      .forEach((rel) => {
        rel.imageId = model.mediaIndex[rel.Target?.split('/media/')[1]]
      })

    // reconcile tables with the default styles
    const tableOptions = {
      styles: model.styles,
    }
    Object.values(model.tables).forEach((table) => {
      tableXform.reconcile(table, tableOptions)
    })

    const sheetOptions = {
      styles: model.styles,
      sharedStrings: model.sharedStrings,
      media: model.media,
      mediaIndex: model.mediaIndex,
      date1904: model.properties && model.properties.date1904,
      drawings: model.drawings,
      comments: model.comments,
      tables: model.tables,
      vmlDrawings: model.vmlDrawings,
    }
    model.worksheets.forEach((worksheet) => {
      worksheet.relationships = model.worksheetRels[worksheet.sheetNo]
      worksheetXform.reconcile(worksheet, sheetOptions)
    })

    // delete unnecessary parts
    delete model.worksheetHash
    delete model.worksheetRels
    delete model.globalRels
    delete model.sharedStrings
    delete model.workbookRels
    delete model.sheetDefs
    // (a copy, as cells share the parts of it)
    model.defaultStyle = _.deepMerge({}, model.styles?.getStyleModel(0))
    delete model.styles
    delete model.mediaIndex
    delete model.drawings
    delete model.drawingRels
    delete model.vmlDrawings
  }

  async _processWorksheetEntry(stream, model, sheetNo, options, path) {
    const xform = new WorksheetXform({ ...options, made: model.made })
    const worksheet = await xform.parseStream(stream)
    worksheet.sheetNo = sheetNo
    model.worksheetHash[path] = worksheet
    model.worksheets.push(worksheet)
  }

  async _processCommentEntry(stream, model, name) {
    const xform = new CommentsXform()
    const comments = await xform.parseStream(stream)
    if (comments) model.comments[`../${name}.xml`] = comments
  }

  async _processTableEntry(stream, model, name) {
    const xform = new TableXform()
    const table = await xform.parseStream(stream)
    // (it can be the part for single cells of an XML map)
    if (table) model.tables[`../tables/${name}.xml`] = table
  }

  async _processWorksheetRelsEntry(stream, model, sheetNo) {
    const xform = new RelationshipsXform()
    const relationships = await xform.parseStream(stream)
    model.worksheetRels[sheetNo] = relationships
  }

  async _processMediaEntry(entry, model, filename) {
    const lastDot = filename.lastIndexOf('.')
    // if we can't determine extension, ignore it
    if (lastDot >= 1) {
      const extension = filename.substr(lastDot + 1).toLowerCase()
      const name = filename.substr(0, lastDot)
      await new Promise((resolve, reject) => {
        const streamBuf = new StreamBuf()
        streamBuf.on('finish', () => {
          model.mediaIndex[filename] = model.media.length
          model.mediaIndex[name] = model.media.length
          const medium = {
            type: 'image',
            name,
            extension,
            buffer: streamBuf.toBuffer(),
          }
          model.media.push(medium)
          resolve()
        })
        entry.on('error', (error) => {
          reject(error)
        })
        entry.pipe(streamBuf)
      })
    }
  }

  async _processDrawingEntry(entry, model, name) {
    const xform = new DrawingXform()
    const drawing = await xform.parseStream(entry)
    // (it can be the part for the shapes in a chart)
    if (drawing) model.drawings[name] = drawing
  }

  async _processDrawingRelsEntry(entry, model, name) {
    const xform = new RelationshipsXform()
    const relationships = await xform.parseStream(entry)
    model.drawingRels[name] = relationships
  }

  async _processVmlDrawingEntry(entry, model, name) {
    const xform = new VmlNotesXform()
    const vmlDrawing = await xform.parseStream(entry)
    model.vmlDrawings[`../drawings/${name}.vml`] = vmlDrawing
  }

  async _processThemeEntry(entry, model, name) {
    await new Promise((resolve, reject) => {
      // TODO: stream entry into buffer and store the xml in the model.themes[]
      const stream = new StreamBuf()
      entry.on('error', reject)
      stream.on('error', reject)
      stream.on('finish', () => {
        model.themes[name] = utils.fromStrict(stream.read().toString())
        resolve()
      })
      entry.pipe(stream)
    })
  }

  /**
   * @deprecated since version 4.0. You should use `#read` instead. Please follow upgrade instruction: https://github.com/exceljs/exceljs/blob/master/UPGRADE-4.0.md
   */
  createInputStream() {
    throw new Error(
      '`XLSX#createInputStream` is deprecated. You should use `XLSX#read` instead. This method will be removed in version 5.0. Please follow upgrade instruction: https://github.com/exceljs/exceljs/blob/master/UPGRADE-4.0.md',
    )
  }

  async read(stream, options) {
    // TODO: Remove once node v8 is deprecated
    // Detect and upgrade old streams
    if (!stream[Symbol.asyncIterator] && stream.pipe) {
      stream = stream.pipe(new PassThrough())
    }
    const chunks = []
    for await (const chunk of stream) {
      chunks.push(chunk)
    }
    return this.load(Buffer.concat(chunks), options)
  }

  async load(data, options) {
    let buffer
    if (options && options.base64) {
      buffer = Buffer.from(data.toString(), 'base64')
    } else {
      buffer = data
    }

    const model = {
      worksheets: [],
      worksheetHash: {},
      worksheetRels: [],
      themes: Object.create(null),
      themeRels: Object.create(null),
      media: [],
      mediaIndex: Object.create(null),
      drawings: Object.create(null),
      drawingRels: Object.create(null),
      comments: Object.create(null),
      // by the target of a relationship, which a file can set to __proto__
      tables: Object.create(null),
      vmlDrawings: Object.create(null),
      made: { cells: 0 },
    }

    let files
    try {
      // A Node Buffer/Uint8Array can go straight to fflate; only wrap other
      // inputs (e.g. ArrayBuffer) so large buffers aren't needlessly copied.
      const bytes =
        buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
      files = unzipSync(bytes)
    } catch (error) {
      throw new Error(
        "Can't read the data of 'the loaded zip file'. Is it in a supported JavaScript type (Buffer, ArrayBuffer, Uint8Array) ?",
        { cause: error },
      )
    }
    // Zero-copy Buffer view over a fflate entry, so the inflated bytes for each
    // entry aren't copied again while streaming/decoding large workbooks.
    const asBuffer = (u8) =>
      Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)
    for (const [rawEntryName, u8] of Object.entries(files)) {
      /* eslint-disable no-await-in-loop */
      // fflate encodes directory records as keys ending in '/'
      if (!rawEntryName.endsWith('/')) {
        let entryName = rawEntryName
        if (entryName[0] === '/') {
          entryName = entryName.substr(1)
        }
        let stream
        if (
          entryName.match(/xl\/media\//) ||
          // themes are not parsed as stream
          entryName.match(/xl\/theme\/(?!themeOverride)([^/]+)[.]xml$/)
        ) {
          stream = new PassThrough()
          stream.write(asBuffer(u8))
        } else {
          // use object mode to avoid buffer-string convention
          stream = new PassThrough({
            writableObjectMode: true,
            readableObjectMode: true,
          })
          let content
          // https://www.npmjs.com/package/process
          if (process.browser) {
            // running in browser, use TextDecoder if possible
            content = bufferToString(asBuffer(u8))
          } else {
            // running in node.js
            content = asBuffer(u8).toString('utf8')
          }
          const chunkSize = 16 * 1024
          for (let i = 0; i < content.length; i += chunkSize) {
            stream.write(content.substring(i, i + chunkSize))
          }
        }
        stream.end()
        switch (entryName) {
          case '_rels/.rels':
            model.globalRels = await this.parseRels(stream)
            break

          case 'xl/workbook.xml': {
            const workbook = await this.parseWorkbook(stream)
            model.sheets = workbook.sheets
            model.definedNames = workbook.definedNames
            model.views = workbook.views
            model.properties = workbook.properties
            model.calcProperties = workbook.calcProperties
            break
          }

          case 'xl/_rels/workbook.xml.rels':
            model.workbookRels = await this.parseRels(stream)
            break

          // (1C:Enterprise before 8.3.10 writes it with a capital S)
          case 'xl/SharedStrings.xml':
          case 'xl/sharedStrings.xml':
            model.sharedStrings = new SharedStringsXform()
            await model.sharedStrings.parseStream(stream)
            break

          case 'xl/styles.xml': {
            const styles = new StylesXform()
            // (an empty file counts as none)
            if (await styles.parseStream(stream)) model.styles = styles
            break
          }

          case 'docProps/app.xml': {
            const appXform = new AppXform()
            const appProperties = await appXform.parseStream(stream)
            model.company = appProperties?.company
            model.manager = appProperties?.manager
            break
          }

          case 'docProps/core.xml': {
            const coreXform = new CoreXform()
            const coreProperties = await coreXform.parseStream(stream)
            Object.assign(model, coreProperties)
            break
          }

          default: {
            // a file elsewhere, such as xl/a/xl/tables/table1.xml, is no part
            // of the workbook, and a second file for a worksheet would read
            // the relationships of the first one again
            if (entryName.lastIndexOf('xl/') !== 0) {
              break
            }
            let match = entryName.match(/xl\/worksheets\/sheet(\d+)[.]xml$/)
            if (match) {
              await this._processWorksheetEntry(
                stream,
                model,
                match[1],
                options,
                entryName,
              )
              break
            }
            match = entryName.match(
              /xl\/worksheets\/_rels\/sheet(\d+)[.]xml[.]rels$/,
            )
            if (match) {
              await this._processWorksheetRelsEntry(stream, model, match[1])
              break
            }
            match = entryName.match(
              /xl\/theme\/(?!themeOverride)([^/]+)[.]xml$/,
            )
            if (match) {
              await this._processThemeEntry(stream, model, match[1])
              break
            }
            match = entryName.match(/xl\/media\/([^/\\]+[.][a-zA-Z0-9]{3,4})$/)
            if (match) {
              await this._processMediaEntry(stream, model, match[1])
              break
            }
            match = entryName.match(/xl\/theme\/_rels\/([^/]+)[.]xml[.]rels$/)
            if (match) {
              model.themeRels[match[1]] = (await this.parseRels(stream)) || []
              break
            }
            match = entryName.match(/xl\/drawings\/([^/]+)[.]xml$/)
            if (match) {
              await this._processDrawingEntry(stream, model, match[1])
              break
            }
            // the second one is what openpyxl writes
            match = entryName.match(
              /xl\/(comments[^/]*|comments\/[^/]+)[.]xml$/,
            )
            if (match) {
              await this._processCommentEntry(stream, model, match[1])
              break
            }
            match = entryName.match(/xl\/tables\/([^/]+)[.]xml$/)
            if (match) {
              await this._processTableEntry(stream, model, match[1])
              break
            }
            match = entryName.match(
              /xl\/drawings\/_rels\/([^/]+)[.]xml[.]rels$/,
            )
            if (match) {
              await this._processDrawingRelsEntry(stream, model, match[1])
              break
            }
            match = entryName.match(/xl\/drawings\/([^/]+)[.]vml$/)
            if (match) {
              await this._processVmlDrawingEntry(stream, model, match[1])
              break
            }
          }
        }
      }
    }

    this.reconcile(model, options)

    // apply model
    this.workbook.model = model
    return this.workbook
  }

  // =========================================================================
  // Write

  async addMedia(zip, model) {
    await Promise.all(
      model.media.map(async (medium) => {
        if (medium.type === 'image') {
          const filename = `xl/media/${medium.name}.${medium.extension}`
          if (medium.filename) {
            const data = await fsReadFileAsync(medium.filename)
            return zip.append(data, { name: filename })
          }
          if (medium.buffer) {
            return zip.append(medium.buffer, { name: filename })
          }
          if (medium.base64) {
            const dataimg64 = medium.base64
            const content = dataimg64.substring(dataimg64.indexOf(',') + 1)
            return zip.append(content, { name: filename, base64: true })
          }
        }
        throw new Error('Unsupported media')
      }),
    )
  }

  addDrawings(zip, model) {
    const drawingXform = new DrawingXform()
    const relsXform = new RelationshipsXform()

    model.worksheets.forEach((worksheet) => {
      const { drawing } = worksheet
      if (drawing) {
        drawingXform.prepare(drawing, {})
        let xml = drawingXform.toXml(drawing)
        zip.append(xml, { name: `xl/drawings/${drawing.name}.xml` })

        xml = relsXform.toXml(drawing.rels)
        zip.append(xml, { name: `xl/drawings/_rels/${drawing.name}.xml.rels` })
      }
    })
  }

  addTables(zip, model) {
    const tableXform = new TableXform()

    model.worksheets.forEach((worksheet) => {
      const { tables } = worksheet
      tables.forEach((table) => {
        tableXform.prepare(table, {})
        const tableXml = tableXform.toXml(table)
        zip.append(tableXml, { name: `xl/tables/${table.target}` })
      })
    })
  }

  addPivotTables(zip, model) {
    if (!model.pivotTables.length) return

    const pivotTable = model.pivotTables[0]

    const pivotCacheRecordsXform = new PivotCacheRecordsXform()
    const pivotCacheDefinitionXform = new PivotCacheDefinitionXform()
    const pivotTableXform = new PivotTableXform()
    const relsXform = new RelationshipsXform()

    // pivot cache records
    // --------------------------------------------------
    // copy of the source data.
    //
    // Note: cells in the columns of the source data which are part
    // of the "rows" or "columns" of the pivot table configuration are
    // replaced by references to their __cache field__ identifiers.
    // See "pivot cache definition" below.

    let xml = pivotCacheRecordsXform.toXml(pivotTable)
    zip.append(xml, { name: 'xl/pivotCache/pivotCacheRecords1.xml' })

    // pivot cache definition
    // --------------------------------------------------
    // cache source (source data):
    //    ref="A1:E7" on sheet="Sheet1"
    // cache fields:
    //    - 0: "A" (a1, a2, a3)
    //    - 1: "B" (b1, b2)
    //    - ...

    xml = pivotCacheDefinitionXform.toXml(pivotTable)
    zip.append(xml, { name: 'xl/pivotCache/pivotCacheDefinition1.xml' })

    xml = relsXform.toXml([
      {
        Id: 'rId1',
        Type: XLSX.RelType.PivotCacheRecords,
        Target: 'pivotCacheRecords1.xml',
      },
    ])
    zip.append(xml, {
      name: 'xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels',
    })

    // pivot tables (on destination worksheet)
    // --------------------------------------------------
    // location: ref="A3:E15"
    // pivotFields
    // rowFields and rowItems
    // colFields and colItems
    // dataFields
    // pivotTableStyleInfo

    xml = pivotTableXform.toXml(pivotTable)
    zip.append(xml, { name: 'xl/pivotTables/pivotTable1.xml' })

    xml = relsXform.toXml([
      {
        Id: 'rId1',
        Type: XLSX.RelType.PivotCacheDefinition,
        Target: '../pivotCache/pivotCacheDefinition1.xml',
      },
    ])
    zip.append(xml, { name: 'xl/pivotTables/_rels/pivotTable1.xml.rels' })
  }

  async addContentTypes(zip, model) {
    const xform = new ContentTypesXform()
    const xml = xform.toXml(model)
    zip.append(xml, { name: '[Content_Types].xml' })
  }

  async addApp(zip, model) {
    const xform = new AppXform()
    const xml = xform.toXml(model)
    zip.append(xml, { name: 'docProps/app.xml' })
  }

  async addCore(zip, model) {
    const coreXform = new CoreXform()
    zip.append(coreXform.toXml(model), { name: 'docProps/core.xml' })
  }

  async addThemes(zip, model) {
    // The other parts refer to one theme with this name. A file can have none,
    // or call it something else.
    const themes = model.themes || {}
    const name = themes.theme1 ? 'theme1' : Object.keys(themes)[0]
    zip.append(themes[name] || theme1Xml, { name: 'xl/theme/theme1.xml' })

    const rels = model.themeRels && model.themeRels[name]
    if (rels) {
      const xml = new RelationshipsXform().toXml(
        rels.flatMap(({ imageId, ...rel }) => {
          if (rel.TargetMode === 'External') return [rel]
          // (no other part of a theme is saved)
          const medium = model.media[imageId]
          if (!medium) return []
          const Target = `../media/${medium.name}.${medium.extension}`
          return [{ ...rel, Target }]
        }),
      )
      zip.append(xml, { name: 'xl/theme/_rels/theme1.xml.rels' })
    }
  }

  async addOfficeRels(zip) {
    const xform = new RelationshipsXform()
    const xml = xform.toXml([
      {
        Id: 'rId1',
        Type: XLSX.RelType.OfficeDocument,
        Target: 'xl/workbook.xml',
      },
      {
        Id: 'rId2',
        Type: XLSX.RelType.CoreProperties,
        Target: 'docProps/core.xml',
      },
      {
        Id: 'rId3',
        Type: XLSX.RelType.ExtenderProperties,
        Target: 'docProps/app.xml',
      },
    ])
    zip.append(xml, { name: '_rels/.rels' })
  }

  async addWorkbookRels(zip, model) {
    let count = 1
    const relationships = [
      { Id: `rId${count++}`, Type: XLSX.RelType.Styles, Target: 'styles.xml' },
      {
        Id: `rId${count++}`,
        Type: XLSX.RelType.Theme,
        Target: 'theme/theme1.xml',
      },
    ]
    if (model.sharedStrings.count) {
      relationships.push({
        Id: `rId${count++}`,
        Type: XLSX.RelType.SharedStrings,
        Target: 'sharedStrings.xml',
      })
    }
    if ((model.pivotTables || []).length) {
      const pivotTable = model.pivotTables[0]
      pivotTable.rId = `rId${count++}`
      relationships.push({
        Id: pivotTable.rId,
        Type: XLSX.RelType.PivotCacheDefinition,
        Target: 'pivotCache/pivotCacheDefinition1.xml',
      })
    }
    model.worksheets.forEach((worksheet) => {
      worksheet.rId = `rId${count++}`
      relationships.push({
        Id: worksheet.rId,
        Type: XLSX.RelType.Worksheet,
        Target: `worksheets/sheet${worksheet.id}.xml`,
      })
    })
    const xform = new RelationshipsXform()
    const xml = xform.toXml(relationships)
    zip.append(xml, { name: 'xl/_rels/workbook.xml.rels' })
  }

  async addSharedStrings(zip, model) {
    if (model.sharedStrings && model.sharedStrings.count) {
      zip.append(model.sharedStrings.xml, { name: 'xl/sharedStrings.xml' })
    }
  }

  async addStyles(zip, model) {
    const { xml } = model.styles
    if (xml) {
      zip.append(xml, { name: 'xl/styles.xml' })
    }
  }

  async addWorkbook(zip, model) {
    const xform = new WorkbookXform()
    zip.append(xform.toXml(model), { name: 'xl/workbook.xml' })
  }

  async addWorksheets(zip, model) {
    // preparation phase
    const { date1904 } = model.properties
    const worksheetXform = new WorksheetXform({ date1904 })
    const relationshipsXform = new RelationshipsXform()
    const commentsXform = new CommentsXform()
    const vmlNotesXform = new VmlNotesXform()

    // write sheets
    model.worksheets.forEach((worksheet) => {
      let xmlStream = new XmlStream()
      worksheetXform.render(xmlStream, worksheet)
      zip.append(xmlStream.xml, {
        name: `xl/worksheets/sheet${worksheet.id}.xml`,
      })

      if (worksheet.rels && worksheet.rels.length) {
        xmlStream = new XmlStream()
        relationshipsXform.render(xmlStream, worksheet.rels)
        zip.append(xmlStream.xml, {
          name: `xl/worksheets/_rels/sheet${worksheet.id}.xml.rels`,
        })
      }

      if (worksheet.comments.length > 0) {
        xmlStream = new XmlStream()
        commentsXform.render(xmlStream, worksheet)
        zip.append(xmlStream.xml, { name: `xl/comments${worksheet.id}.xml` })

        xmlStream = new XmlStream()
        vmlNotesXform.render(xmlStream, worksheet)
        zip.append(xmlStream.xml, {
          name: `xl/drawings/vmlDrawing${worksheet.id}.vml`,
        })
      }
    })
  }

  _finalize(zip) {
    return new Promise((resolve, reject) => {
      zip.on('finish', () => {
        resolve(this)
      })
      zip.on('error', reject)
      zip.finalize()
    })
  }

  prepareModel(model, options) {
    // ensure following properties have sane values
    model.creator = model.creator || 'ExcelJS'
    model.lastModifiedBy = model.lastModifiedBy || 'ExcelJS'
    model.created = model.created || new Date()
    model.modified = model.modified || new Date()

    model.useSharedStrings =
      options.useSharedStrings !== undefined ? options.useSharedStrings : true
    model.useStyles = options.useStyles !== undefined ? options.useStyles : true

    // Manage the shared strings
    model.sharedStrings = new SharedStringsXform()

    // add a style manager to handle cell formats, fonts, etc.
    model.styles = model.useStyles
      ? new StylesXform(true, model.defaultStyle)
      : new StylesXform.Mock()

    // prepare all of the things before the render
    const workbookXform = new WorkbookXform()
    const worksheetXform = new WorksheetXform()

    workbookXform.prepare(model)

    const worksheetOptions = {
      sharedStrings: model.sharedStrings,
      styles: model.styles,
      date1904: model.properties.date1904,
      drawingsCount: 0,
      media: model.media,
      pivotTables: model.pivotTables,
    }
    worksheetOptions.drawings = model.drawings = []
    worksheetOptions.commentRefs = model.commentRefs = []
    let tableCount = 0
    model.tables = []
    const tableNames = new Map()
    // (a table can't have a defined name either)
    const reserved = new Set(
      [...model.definedNames, ...model.worksheets.flatMap((ws) => ws.tables)]
        .flatMap(({ name, displayName = name }) => [name, displayName])
        .map(lower),
    )
    model.worksheets.forEach((worksheet) => {
      // a save writes ids into rules, tables and columns, and another save can
      // use the same ones at the same time
      const copy = (item) => ({
        __proto__: Object.getPrototypeOf(item),
        ...item,
      })
      worksheet.conditionalFormattings = worksheet.conditionalFormattings.map(
        (cf) => ({ ...cf, rules: cf.rules.map(copy) }),
      )
      worksheet.tables = worksheet.tables.map((table) => ({
        ...table,
        // (table.getColumn() returns an object around the column)
        columns: table.columns.map((column) => copy(column.column || column)),
      }))

      renameTables(worksheet, tableNames, reserved)

      // assign unique filenames to tables
      worksheet.tables.forEach((table) => {
        tableCount++
        table.target = `table${tableCount}.xml`
        table.id = tableCount
        model.tables.push(table)
      })

      worksheetXform.prepare(worksheet, worksheetOptions)
    })

    // TODO: workbook drawing list
  }

  async write(stream, options) {
    utils.checkWritable(stream)
    options = options || {}
    const { model } = this.workbook
    const zip = new ZipStream.ZipWriter(options.zip)
    zip.pipe(stream)

    this.prepareModel(model, options)

    // render
    await this.addContentTypes(zip, model)
    await this.addOfficeRels(zip, model)
    await this.addWorkbookRels(zip, model)
    await this.addWorksheets(zip, model)
    await this.addSharedStrings(zip, model) // always after worksheets
    await this.addDrawings(zip, model)
    await this.addTables(zip, model)
    await this.addPivotTables(zip, model)
    await Promise.all([this.addThemes(zip, model), this.addStyles(zip, model)])
    await this.addMedia(zip, model)
    await Promise.all([this.addApp(zip, model), this.addCore(zip, model)])
    await this.addWorkbook(zip, model)
    return this._finalize(zip)
  }

  async writeFile(filename, options) {
    // (opening the file empties it, so not before the workbook is complete)
    const buffer = await this.writeBuffer(options)
    await fs.promises.writeFile(filename, buffer)
  }

  async writeBuffer(options) {
    const stream = new StreamBuf()
    await this.write(stream, options)
    return stream.read()
  }
}

XLSX.RelType = require('./rel-type')

module.exports = XLSX
