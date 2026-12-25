const { Readable } = require('stream')

const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')
const HyperlinkReader = verquire('stream/xlsx/hyperlink-reader')
const WorksheetReader = verquire('stream/xlsx/worksheet-reader')

// Every object inherits these names. A lookup of one in a plain object finds a
// built-in, and a write to the result changes that built-in for the whole
// process.
const INHERITED = ['__proto__', 'constructor', 'toString']
const BUILT_INS = [Object.prototype, Object, Object.prototype.toString]

const DATA_BAR = {
  type: 'dataBar',
  gradient: false,
  cfvo: [{ type: 'min' }, { type: 'max' }],
  color: { argb: 'FF00FF00' },
}
const TRIANGLES = {
  type: 'iconSet',
  iconSet: '3Triangles',
  cfvo: [0, 33, 67].map((value) => ({ type: 'percent', value })),
}

describe('names that every object inherits', () => {
  let originalKeys

  // Returns the keys that were added to the built-ins, and removes them. Call it
  // before any assertion: chai and all later specs use the same built-ins.
  function takeAddedKeys() {
    return BUILT_INS.flatMap((builtIn, i) => {
      const added = Reflect.ownKeys(builtIn).filter(
        (key) => !originalKeys[i].includes(key),
      )
      added.forEach((key) => delete builtIn[key])
      return added
    })
  }

  beforeEach(() => {
    originalKeys = BUILT_INS.map((builtIn) => Reflect.ownKeys(builtIn))
  })
  afterEach(takeAddedKeys)

  async function saveEdited(wb, path, pattern, replacement) {
    const files = unzipSync(await wb.xlsx.writeBuffer())
    const xml = strFromU8(files[path])
    expect(xml).to.match(pattern)
    files[path] = strToU8(xml.replace(pattern, replacement))
    return Buffer.from(zipSync(files))
  }

  async function load(buffer) {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    return wb
  }

  function workbookWithTable() {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addTable({
      name: 'table',
      ref: 'A1',
      columns: [{ name: 'a', style: { font: { bold: true } } }],
      rows: [[1]],
    })
    return wb
  }

  function workbookWithFormat(...rules) {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addConditionalFormatting({ ref: 'A1:A3', rules })
    return wb
  }

  INHERITED.forEach((name) => {
    it(`keeps the defined name of a cell in the sheet ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet(name).getCell('A1').name = 'x'
      const wb2 = await load(await wb.xlsx.writeBuffer())

      expect(takeAddedKeys()).to.deep.equal([])
      expect(wb2.getWorksheet(name).getCell('A1').name).to.equal('x')
    })

    it(`loads a conditional format with the id and range ${name}`, async () => {
      const wb2 = await load(
        await saveEdited(
          workbookWithFormat(DATA_BAR),
          'xl/worksheets/sheet1.xml',
          /(<x14:cfRule [^>]*id=")[^"]*(.*<xm:sqref>)[^<]*/,
          `$1${name}$2${name}`,
        ),
      )

      expect(takeAddedKeys()).to.deep.equal([])
      const formats = wb2.getWorksheet('sheet').conditionalFormattings
      expect(formats.map(({ ref }) => ref)).to.deep.equal(['A1:A3', name])
    })

    it(`does not take ${name} for the table of a sheet`, async () => {
      const wb = await load(
        await saveEdited(
          workbookWithTable(),
          'xl/worksheets/_rels/sheet1.xml.rels',
          /Target="[^"]*table1\.xml"/,
          `Target="${name}"`,
        ),
      )
      await wb.xlsx.writeBuffer()

      expect(takeAddedKeys()).to.deep.equal([])
      expect(wb.getWorksheet('sheet').getTables()).to.deep.equal([])
    })

    it(`does not take ${name} for the shapes of notes`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').note = 'x'
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/worksheets/_rels/sheet1.xml.rels',
          /Target="[^"]*\.vml"/,
          `Target="${name}"`,
        ),
      )

      expect(wb2.getWorksheet('sheet').getCell('A1').note).to.equal('x')
    })

    it(`does not take ${name} for the style of a table column`, async () => {
      const wb = await load(
        await saveEdited(
          workbookWithTable(),
          'xl/tables/table1.xml',
          /(<tableColumn [^>]*dataDxfId=")[^"]*/,
          `$1${name}`,
        ),
      )
      const column = wb.getWorksheet('sheet').getTable('table').getColumn(0)

      expect(column.style).to.be.undefined()
      const files = unzipSync(await wb.xlsx.writeBuffer())
      expect(strFromU8(files['xl/tables/table1.xml'])).not.to.contain('DxfId')
    })

    it(`does not take ${name} for a column to splice`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.columns = [{ key: 'a' }]
      ws.spliceColumns(name, 1)

      expect(takeAddedKeys()).to.deep.equal([])
      expect(ws.columns.map(({ key }) => key)).to.deep.equal(['a'])
    })

    it(`finds no column or table ${name}`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
      const sheets = [
        ws,
        writer.addWorksheet('sheet'),
        new WorksheetReader({ id: 1 }),
      ]
      sheets.forEach((sheet) => {
        expect(() => sheet.getColumn(name)).to.throw('Out of bounds')
        expect(sheet.getColumnKey(name)).to.be.undefined()
      })
      expect(() => ws.getRow(1).getCell(name)).to.throw('Out of bounds')
      expect(ws.getTable(name)).to.be.undefined()

      const table = workbookWithTable().getWorksheet('sheet').getTable('table')
      expect(table.getColumn(name).column).to.be.undefined()
    })

    // The row has no such value, but it inherits a built-in under that key.
    it(`leaves the cell empty in a column with the key ${name}`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.columns = [{ key: name }]

      expect(ws.addRow({}).getCell(1).value).to.be.null()
    })

    it(`finds no image or data validation ${name}`, () => {
      const wb = new ExcelJS.Workbook()
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
      const { dataValidations } = wb.addWorksheet('sheet')

      expect(wb.getImage(name)).to.be.undefined()
      expect(writer.getImage(name)).to.be.undefined()
      expect(dataValidations.find(name)).to.be.undefined()
    })

    it(`takes ${name} for a pivot table only if the source has it`, () => {
      const pivotOn = (header) => {
        const wb = new ExcelJS.Workbook()
        const sourceSheet = wb.addWorksheet('source')
        sourceSheet.addRows([
          [header, 'B', 'C'],
          ['a', 'b', 1],
        ])
        return wb.addWorksheet('sheet').addPivotTable({
          sourceSheet,
          rows: [name],
          columns: ['B'],
          values: ['C'],
          metric: 'sum',
        })
      }

      expect(pivotOn(name).rows).to.deep.equal([0])
      expect(() => pivotOn('A')).to.throw(`"${name}" was not found`)
    })

    it(`keeps the defined name ${name} of a cell`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').name = name
      const wb2 = await load(await wb.xlsx.writeBuffer())

      expect(wb2.getWorksheet('sheet').getCell('A1').name).to.equal(name)
    })

    it(`keeps the number format ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').numFmt = name
      const wb2 = await load(await wb.xlsx.writeBuffer())

      expect(wb2.getWorksheet('sheet').getCell('A1').numFmt).to.equal(name)
    })

    it(`does not take ${name} for a background image`, async () => {
      const wb = new ExcelJS.Workbook()
      const id = wb.addImage({ buffer: Buffer.from('x'), extension: 'png' })
      wb.addWorksheet('sheet').addBackgroundImage(id)
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/worksheets/_rels/sheet1.xml.rels',
          /(\/media\/)[^"]*/,
          `$1${name}`,
        ),
      )

      const ws = wb2.getWorksheet('sheet')
      expect(ws.getBackgroundImageId()).to.be.undefined()
    })

    it(`does not take ${name} for a reading order`, async () => {
      const wb = new ExcelJS.Workbook()
      const alignment = { indent: 1, readingOrder: 'rtl' }
      wb.addWorksheet('sheet').getCell('A1').alignment = alignment
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/styles.xml',
          /(<alignment [^>]*readingOrder=")[^"]*/,
          `$1${name}`,
        ),
      )

      const cell = wb2.getWorksheet('sheet').getCell('A1')
      expect(cell.alignment).to.deep.equal({ indent: 1 })
    })

    it(`does not take ${name} for the state of a view`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet', { views: [{ state: 'frozen', xSplit: 1 }] })
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/worksheets/sheet1.xml',
          /(<pane [^>]*state=")[^"]*/,
          `$1${name}`,
        ),
      )

      // the default
      expect(wb2.getWorksheet('sheet').views[0].state).to.equal('split')
    })

    it(`does not take ${name} for a shared formula in a file`, async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').value = {
        formula: 'B1',
        shareType: 'shared',
        ref: 'A1:A2',
      }
      ws.getCell('A2').value = { sharedFormula: 'A1' }
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/worksheets/sheet1.xml',
          /(<f t="shared" si=")[^"]*("\/>)/,
          `$1${name}$2`,
        ),
      )

      const { value } = wb2.getWorksheet('sheet').getCell('A2')
      expect(value.sharedFormula).to.be.undefined()
    })

    it(`does not take ${name} for the master of a shared formula`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').value = { sharedFormula: name }
      const error = await wb.xlsx.writeBuffer().catch((e) => e)

      expect(takeAddedKeys()).to.deep.equal([])
      expect(error.message).to.contain('Shared Formula master must exist')
    })

    it(`does not take ${name} for the master of a merged cell`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.mergeCells('A1:B1')
      const { model } = ws
      model.rows[0].cells[1].master = name
      expect(() => {
        ws.model = model
      }).to.throw('Invalid column letter')
    })

    it(`does not take ${name} for the master when streaming`, () => {
      const ws = new ExcelJS.stream.xlsx.WorkbookWriter().addWorksheet('sheet')
      ws.getCell('A1').value = { sharedFormula: name }
      let error
      try {
        ws.commit()
      } catch (e) {
        error = e
      }

      expect(takeAddedKeys()).to.deep.equal([])
      expect(error.message).to.contain('Shared Formula master must exist')
    })
  })

  INHERITED.forEach((name) => {
    it(`keeps a table called ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      // (each object that inherits from a table has a name and a ref too)
      ;[name, 'name', 'ref'].forEach((tableName, i) => {
        const columns = [{ name: 'a' }]
        ws.addTable({
          name: tableName,
          ref: `A${i * 3 + 1}`,
          columns,
          rows: [],
        })
      })
      const wb2 = await load(await wb.xlsx.writeBuffer())

      ;[ws, wb2.getWorksheet('sheet')].forEach((sheet) => {
        const names = sheet.getTables().map((table) => table.name)
        expect(names).to.deep.equal([name, 'name', 'ref'])
        expect(sheet.getTable(name).name).to.equal(name)
        const { writable } = Object.getOwnPropertyDescriptor(sheet.tables, name)
        expect(writable).to.equal(true)
        sheet.removeTable(name)
        expect(sheet.getTable(name)).to.be.undefined()
      })
    })

    it(`keeps a table that is renamed to ${name}`, () => {
      const ws = workbookWithTable().getWorksheet('sheet')
      const table = ws.getTable('table')
      table.name = name

      expect(ws.getTables()).to.deep.equal([table])
      expect(ws.getTable(name)).to.equal(table)
    })

    // Column has a font, and a number that can't be set
    it(`keeps the values of the columns next to ${name}`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
      const sheets = [ws, writer.addWorksheet('sheet')]
      sheets.forEach((sheet) => {
        sheet.columns = [{ key: name }, { key: 'font' }, { key: 'number' }]
        const row = sheet.addRow({ font: 'x', number: 5 })
        expect(row.values).to.deep.equal([, , 'x', 5])
      })

      const reader = new WorksheetReader({ id: 1 })
      reader.setColumnKey(name, reader.getColumn(1))
      reader.setColumnKey('number', reader.getColumn(2))
      expect(reader.getColumnKey('number').number).to.equal(2)
    })

    it(`does not take ${name} for the id of an image`, async () => {
      const save = (add, id) => {
        const wb = new ExcelJS.Workbook()
        add(wb.addWorksheet('sheet'), id)
        return wb.xlsx.writeBuffer().catch((e) => e.message)
      }
      const addImage = (ws, id) => ws.addImage(id, 'A1:B2')
      const addBackground = (ws, id) => ws.addBackgroundImage(id)

      // the same as for any other image that is missing
      expect(await save(addImage, name)).to.equal(await save(addImage, 99))
      expect(await save(addBackground, name)).to.equal(
        await save(addBackground, 99),
      )
    })

    it(`loads the other sheets if one has the id ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('a')
      wb.addWorksheet('b')
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/workbook.xml',
          /(name="a"[^>]*r:id=")[^"]*/,
          `$1${name}`,
        ),
      )

      expect(wb2.worksheets.map((ws) => ws.name)).to.deep.equal(['b'])
    })

    it(`does not take ${name} for a relationship of a sheet`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').value = {
        text: 'x',
        hyperlink: 'https://example.com',
      }
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/worksheets/sheet1.xml',
          /(<hyperlink [^>]*r:id=")[^"]*/,
          `$1${name}`,
        ),
      )

      expect(wb2.getWorksheet('sheet').getCell('A1').value).to.equal('x')
    })

    it(`does not take ${name} for the link of an image`, async () => {
      const wb = new ExcelJS.Workbook()
      const id = wb.addImage({ buffer: Buffer.from('x'), extension: 'png' })
      wb.addWorksheet('sheet').addImage(id, {
        tl: { col: 0, row: 0 },
        ext: { width: 10, height: 10 },
        hyperlinks: { hyperlink: 'https://example.com', tooltip: 't' },
      })
      const wb2 = await load(
        await saveEdited(
          wb,
          'xl/drawings/drawing1.xml',
          /(<a:hlinkClick [^>]*r:id=")[^"]*/,
          `$1${name}`,
        ),
      )

      const [{ range }] = wb2.getWorksheet('sheet').getImages()
      expect(range.hyperlinks).to.deep.equal({ rId: name, tooltip: 't' })
    })

    it(`loads a drawing called ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      const id = wb.addImage({ buffer: Buffer.from('x'), extension: 'png' })
      wb.addWorksheet('sheet').addImage(id, 'A1:B2')
      const files = unzipSync(await wb.xlsx.writeBuffer())
      files[`xl/drawings/${name}.xml`] = files['xl/drawings/drawing1.xml']
      delete files['xl/drawings/drawing1.xml']
      // what is left has no relationships
      delete files['xl/drawings/_rels/drawing1.xml.rels']
      const rels = 'xl/worksheets/_rels/sheet1.xml.rels'
      files[rels] = strToU8(strFromU8(files[rels]).replace('drawing1', name))
      const wb2 = await load(Buffer.from(zipSync(files)))

      expect(wb2.getWorksheet('sheet').getImages()).to.deep.equal([])
    })

    it(`does not take ${name} for a value of a style`, async () => {
      const wb = new ExcelJS.Workbook()
      const cell = wb.addWorksheet('sheet').getCell('A1')
      cell.alignment = { horizontal: name, vertical: name, wrapText: true }
      cell.font = { underline: name, bold: true }
      const wb2 = await load(await wb.xlsx.writeBuffer())

      const { alignment, font } = wb2.getWorksheet('sheet').getCell('A1')
      expect(alignment).to.deep.equal({ wrapText: true })
      expect(font).to.deep.equal({ bold: true })
    })

    it(`does not take ${name} for icons of newer versions`, async () => {
      const wb = workbookWithFormat({ ...TRIANGLES, iconSet: name })
      const files = unzipSync(await wb.xlsx.writeBuffer())

      const xml = strFromU8(files['xl/worksheets/sheet1.xml'])
      expect(xml).to.contain(`<iconSet iconSet="${name}">`)
      expect(xml).not.to.contain('<extLst>')
    })

    it(`writes the content type of images with the extension ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addImage({ buffer: Buffer.from('x'), extension: name })
      const files = unzipSync(await wb.xlsx.writeBuffer())

      const xml = strFromU8(files['[Content_Types].xml'])
      expect(xml.toLowerCase()).to.contain(`extension="${name.toLowerCase()}"`)
    })

    it(`does not take ${name} for the type of a cell`, () => {
      const cell = new ExcelJS.Workbook().addWorksheet('sheet').getCell('A1')

      expect(() => {
        cell.model = { address: 'A1', type: name, value: 1 }
      }).to.throw(`Could not create Value of type ${name}`)
    })

    it(`keeps the target of a link with the id ${name} when streaming`, async () => {
      const type =
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
      const reader = new HyperlinkReader({
        iterator: Readable.from([
          `<Relationships><Relationship Id="${name}" Type="${type}" Target="x"/></Relationships>`,
        ]),
        options: { hyperlinks: 'cache' },
      })
      await reader.read()

      expect(Object.keys(reader.hyperlinks)).to.deep.equal([name])
      expect(reader.hyperlinks[name].target).to.equal('x')
    })

    it(`keeps a link with the id ${name}`, async () => {
      const wb = new ExcelJS.Workbook()
      const link = { text: 'x', hyperlink: 'https://example.com' }
      wb.addWorksheet('sheet').getCell('A1').value = link
      const files = unzipSync(await wb.xlsx.writeBuffer())
      const sheet = 'xl/worksheets/sheet1.xml'
      const rels = 'xl/worksheets/_rels/sheet1.xml.rels'
      ;[sheet, rels].forEach((path) => {
        files[path] = strToU8(
          strFromU8(files[path]).replace('"rId1"', `"${name}"`),
        )
      })
      const wb2 = await load(Buffer.from(zipSync(files)))

      expect(wb2.getWorksheet('sheet').getCell('A1').value).to.deep.equal(link)
    })

    it(`keeps a link of the cell ${name} when streaming`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').value = {
        text: 'x',
        hyperlink: 'https://example.com',
      }
      const buffer = await saveEdited(
        wb,
        'xl/worksheets/sheet1.xml',
        /(<hyperlink [^>]*ref=")[^"]*/,
        `$1${name}`,
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'cache' },
      )
      for await (const ws of reader) {
        for await (const row of ws) {
          expect(row.number).to.equal(1)
        }
        expect(Object.keys(ws.hyperlinks)).to.deep.equal([name])
        expect(ws.hyperlinks.hasOwnProperty).to.be.undefined()
      }
    })
  })

  // A file has a data bar in two places, and these icons only in the second one.
  it('puts the two parts of a conditional format together', async () => {
    const wb = workbookWithFormat(DATA_BAR, TRIANGLES)
    const wb2 = await load(await wb.xlsx.writeBuffer())
    const formats = wb2.getWorksheet('sheet').conditionalFormattings

    expect(formats).to.have.length(1)
    const [{ rules }] = formats
    expect(rules.map(({ type }) => type)).to.deep.equal(['dataBar', 'iconSet'])
    expect(rules[0].gradient).to.equal(false)
  })

  it('keeps the style of a table column', async () => {
    const wb = await load(await workbookWithTable().xlsx.writeBuffer())
    const column = wb.getWorksheet('sheet').getTable('table').getColumn(0)

    expect(column.style.font).to.deep.equal({ bold: true })
  })

  it('takes a value that a row has from its class', () => {
    class Person {
      get name() {
        return 'x'
      }
    }
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.columns = [{ key: 'name' }]

    expect(ws.addRow(new Person()).getCell(1).value).to.equal('x')
  })

  it('reads each value of a row once', () => {
    let reads = 0
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.columns = [{ key: 'id' }]
    const row = {
      get id() {
        reads += 1
        return reads
      },
    }

    expect(ws.addRow(row).getCell(1).value).to.equal(1)
    expect(reads).to.equal(1)
  })

  it('does not merge __proto__ from a note', () => {
    const cell = new ExcelJS.Workbook().addWorksheet('sheet').getCell('A1')
    cell.note = JSON.parse(
      '{ "texts": [{ "text": "x" }], "__proto__": { "polluted": true } }',
    )
    const { note } = cell.model.comment

    expect(takeAddedKeys()).to.deep.equal([])
    expect(note.texts).to.deep.equal([{ text: 'x' }])
  })
})
