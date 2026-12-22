const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')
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
      const loadAndSave = async (target) => {
        const buffer = await saveEdited(
          workbookWithTable(),
          'xl/worksheets/_rels/sheet1.xml.rels',
          /Target="[^"]*table1\.xml"/,
          `Target="${target}"`,
        )
        const wb2 = await load(buffer)
        return wb2.xlsx.writeBuffer()
      }
      const error = await loadAndSave(name).catch((e) => e)

      expect(takeAddedKeys()).to.deep.equal([])
      // the same as for any other table that is missing
      const missing = await loadAndSave('missing.xml').catch((e) => e)
      expect(error.message).to.equal(missing.message)
    })

    it(`does not take ${name} for the style of a table column`, async () => {
      const wb = await load(
        await saveEdited(
          workbookWithTable(),
          'xl/tables/table1.xml',
          /(<tableColumn [^>]*dxfId=")[^"]*/,
          `$1${name}`,
        ),
      )
      const column = wb.getWorksheet('sheet').getTable('table').getColumn(0)

      expect(column.style).to.be.undefined()
    })

    it(`does not take ${name} for a column to splice`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.columns = [{ key: 'a' }]
      let error
      try {
        ws.spliceColumns(name, 1)
      } catch (e) {
        error = e
      }

      expect(takeAddedKeys()).to.deep.equal([])
      expect(error.message).to.contain('Out of bounds')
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
