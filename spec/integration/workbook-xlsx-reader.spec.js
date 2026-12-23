const fs = require('fs')

const testutils = require('../utils/index')

const { Readable } = require('stream')
const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

const TEST_FILE_NAME = './spec/out/wb.test.xlsx'

// need some architectural changes to make stream read work properly
// because of: shared strings, sheet names, etc are not read in guaranteed order
describe('WorkbookReader', () => {
  describe('Serialise', () => {
    it('xlsx file', function () {
      this.timeout(10000)
      const wb = testutils.createTestBook(new ExcelJS.Workbook(), 'xlsx')

      return wb.xlsx
        .writeFile(TEST_FILE_NAME)
        .then(() => testutils.checkTestBookReader(TEST_FILE_NAME))
    })
  })

  describe('#readFile', () => {
    describe('Row limit', () => {
      it('should bail out if the file contains more rows than the limit', () => {
        const workbook = new ExcelJS.Workbook()
        // The Fibonacci sheet has 19 rows
        return workbook.xlsx
          .readFile('./spec/integration/data/fibonacci.xlsx', { maxRows: 10 })
          .then(
            () => {
              throw new Error('Promise unexpectedly fulfilled')
            },
            (err) => {
              expect(err.message).to.equal('Max row count (10) exceeded')
            },
          )
      })

      it('should fail fast on a huge file', function () {
        this.timeout(5000)
        const workbook = new ExcelJS.Workbook()
        return workbook.xlsx
          .readFile('./spec/integration/data/huge.xlsx', { maxRows: 100 })
          .then(
            () => {
              throw new Error('Promise unexpectedly fulfilled')
            },
            (err) => {
              expect(err.message).to.equal('Max row count (100) exceeded')
            },
          )
      })

      it('should parse fine if the limit is not exceeded', () => {
        const workbook = new ExcelJS.Workbook()
        return workbook.xlsx.readFile(
          './spec/integration/data/fibonacci.xlsx',
          { maxRows: 20 },
        )
      })
    })

    describe('Column limit', () => {
      it('should bail out if the file contains more cells than the limit', () => {
        const workbook = new ExcelJS.Workbook()
        // The many-columns sheet has 20 columns in row 2
        return workbook.xlsx
          .readFile('./spec/integration/data/many-columns.xlsx', {
            maxCols: 15,
          })
          .then(
            () => {
              throw new Error('Promise unexpectedly fulfilled')
            },
            (err) => {
              expect(err.message).to.equal('Max column count (15) exceeded')
            },
          )
      })

      it('should fail fast on a huge file', function () {
        this.timeout(5000)
        const workbook = new ExcelJS.Workbook()
        return workbook.xlsx
          .readFile('./spec/integration/data/huge.xlsx', { maxCols: 10 })
          .then(
            () => {
              throw new Error('Promise unexpectedly fulfilled')
            },
            (err) => {
              expect(err.message).to.equal('Max column count (10) exceeded')
            },
          )
      })

      it('should parse fine if the limit is not exceeded', () => {
        const workbook = new ExcelJS.Workbook()
        return workbook.xlsx.readFile(
          './spec/integration/data/many-columns.xlsx',
          { maxCols: 40 },
        )
      })
    })
  })

  describe('#read', () => {
    describe('Row limit', () => {
      it('should bail out if the file contains more rows than the limit', () => {
        const workbook = new ExcelJS.Workbook()
        // The Fibonacci sheet has 19 rows
        return workbook.xlsx
          .read(fs.createReadStream('./spec/integration/data/fibonacci.xlsx'), {
            maxRows: 10,
          })
          .then(
            () => {
              throw new Error('Promise unexpectedly fulfilled')
            },
            (err) => {
              expect(err.message).to.equal('Max row count (10) exceeded')
            },
          )
      })

      it('should parse fine if the limit is not exceeded', () => {
        const workbook = new ExcelJS.Workbook()
        return workbook.xlsx.read(
          fs.createReadStream('./spec/integration/data/fibonacci.xlsx'),
          { maxRows: 20 },
        )
      })
    })
  })

  describe('edit styles in existing file', () => {
    beforeEach(function () {
      this.wb = new ExcelJS.Workbook()
      return this.wb.xlsx.readFile(
        './spec/integration/data/test-row-styles.xlsx',
      )
    })

    it('edit styles of single row instead of all', function () {
      const ws = this.wb.getWorksheet(1)

      ws.eachRow((row, rowNo) => {
        if (rowNo % 5 === 0) {
          row.font = { color: { argb: '00ff00' } }
        }
      })

      expect(ws.getRow(3).font.color.argb).to.be.equal(
        ws.getRow(6).font.color.argb,
      )
      expect(ws.getRow(6).font.color.argb).to.be.equal(
        ws.getRow(9).font.color.argb,
      )
      expect(ws.getRow(9).font.color.argb).to.be.equal(
        ws.getRow(12).font.color.argb,
      )
      expect(ws.getRow(12).font.color.argb).not.to.be.equal(
        ws.getRow(15).font.color.argb,
      )
      expect(ws.getRow(15).font.color.argb).not.to.be.equal(
        ws.getRow(18).font.color.argb,
      )
      expect(ws.getRow(15).font.color.argb).to.be.equal(
        ws.getRow(10).font.color.argb,
      )
      expect(ws.getRow(10).font.color.argb).to.be.equal(
        ws.getRow(5).font.color.argb,
      )
    })
  })

  describe('with a spreadsheet that contains formulas', () => {
    before(function () {
      const testContext = this
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx
        .read(fs.createReadStream('./spec/integration/data/formulas.xlsx'))
        .then(() => {
          testContext.worksheet = workbook.getWorksheet()
        })
    })

    describe('with a cell that contains a regular formula', () => {
      beforeEach(function () {
        this.cell = this.worksheet.getCell('A2')
      })

      it('should be classified as a formula cell', function () {
        expect(this.cell.type).to.equal(ExcelJS.ValueType.Formula)
      })

      it('should have text corresponding to the evaluated formula result', function () {
        expect(this.cell.text).to.equal('someone@example.com')
      })

      it('should have the formula source', function () {
        expect(this.cell.model.formula).to.equal(
          '_xlfn.CONCAT("someone","@example.com")',
        )
      })
    })

    describe('with a cell that contains a hyperlinked formula', () => {
      beforeEach(function () {
        this.cell = this.worksheet.getCell('A1')
      })

      it('should be classified as a formula cell', function () {
        expect(this.cell.type).to.equal(ExcelJS.ValueType.Hyperlink)
      })

      it('should have text corresponding to the evaluated formula result', function () {
        expect(this.cell.value.text).to.equal('someone@example.com')
      })

      it('should have the formula source', function () {
        expect(this.cell.model.formula).to.equal(
          '_xlfn.CONCAT("someone","@example.com")',
        )
      })

      it('should contain the linked url', function () {
        expect(this.cell.value.hyperlink).to.equal('mailto:someone@example.com')
        expect(this.cell.hyperlink).to.equal('mailto:someone@example.com')
      })
    })

    it('saves a formula with a link, also if other cells share it', async function () {
      const cell = this.worksheet.getCell('A1')
      const { value } = cell
      const { formula } = cell.model
      this.worksheet.getCell('B1').value = { sharedFormula: 'A1' }
      expect(this.worksheet.getCell('B1').formula).to.equal(formula)

      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(await this.worksheet.workbook.xlsx.writeBuffer())
      const worksheet = workbook.getWorksheet()
      expect(worksheet.getCell('A1').value).to.deep.equal(value)
      expect(worksheet.getCell('A1').model.formula).to.equal(formula)
      expect(worksheet.getCell('B1').formula).to.equal(formula)
    })
  })

  describe('with a spreadsheet that contains a shared string with an escaped underscore', () => {
    before(function () {
      const testContext = this
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx
        .read(
          fs.createReadStream(
            './spec/integration/data/shared_string_with_escape.xlsx',
          ),
        )
        .then(() => {
          testContext.worksheet = workbook.getWorksheet()
        })
    })

    it('should decode the underscore', function () {
      const cell = this.worksheet.getCell('A1')
      expect(cell.value).to.equal('_x000D_')
    })
  })

  describe('with a spreadsheet that has an XML parse error in a worksheet', () => {
    let unhandledRejection
    function unhandledRejectionHandler(err) {
      unhandledRejection = err
    }
    beforeEach(() => {
      process.on('unhandledRejection', unhandledRejectionHandler)
    })
    afterEach(() => {
      process.removeListener('unhandledRejection', unhandledRejectionHandler)
    })

    it('should reject the promise with the sax error', () => {
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx
        .readFile('./spec/integration/data/invalid-xml.xlsx')
        .then(
          () => {
            throw new Error('Promise unexpectedly fulfilled')
          },
          (err) => {
            expect(err.message).to.equal('3:1: text data outside of root node.')
            // Wait a tick before checking for an unhandled rejection
            return new Promise(setImmediate)
          },
        )
        .then(() => {
          expect(unhandledRejection).to.be.undefined()
        })
    })
  })

  it('should read columns, rows and cells without optional attributes', async () => {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('s')
    worksheet.getColumn(1).width = 11
    worksheet.getColumn(2).width = 33
    worksheet.getColumn(2).hidden = true
    worksheet.getColumn(2).numFmt = '0.0'
    worksheet.addRows([[1, 2], [3], [], [4]])
    worksheet.getRow(2).hidden = true
    worksheet.getRow(2).outlineLevel = 1

    const name = 'xl/worksheets/sheet1.xml'
    const parts = unzipSync(await workbook.xlsx.writeBuffer())
    const xml = strFromU8(parts[name])
      .replace(' width="11"', '')
      // only the first ones count
      .replace(
        '</cols>',
        '</cols><cols><col min="1" max="2" width="99"/></cols>',
      )
      .replace(/<row r="[^"]*"/g, '<row')
      .replace(/<c r="[^"4]*"/g, '<c')
    parts[name] = strToU8(xml)

    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from([Buffer.from(zipSync(parts))]),
      { styles: 'cache' },
    )
    const rows = []
    for await (const sheet of reader) {
      for await (const row of sheet) {
        rows.push([row.number, ...row.values.slice(1)])
        expect(sheet.getColumn(1).width).to.equal(9)
        expect(sheet.getColumn(2).width).to.equal(33)
        expect(sheet.getColumn(2).hidden).to.be.true()
        expect(sheet.getColumn(2).numFmt).to.equal('0.0')
        expect(row.model.hidden).to.equal(row.number === 2)
        expect(row.outlineLevel).to.equal(row.number === 2 ? 1 : 0)
      }
    }
    expect(rows).to.deep.equal([
      [1, 1, 2],
      [2, 3],
      [4, 4],
    ])
  })

  describe('with a spreadsheet that is missing some files in the zip container', () => {
    it('should not break', () => {
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx.readFile('./spec/integration/data/missing-bits.xlsx')
    })
  })

  describe('with a spreadsheet that contains images', () => {
    before(function () {
      const testContext = this
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx
        .read(fs.createReadStream('./spec/integration/data/images.xlsx'))
        .then(() => {
          testContext.worksheet = workbook.getWorksheet()
        })
    })

    describe('with image`s tl anchor', () => {
      it('Should integer part of col equals nativeCol', function () {
        this.worksheet.getImages().forEach((image) => {
          expect(Math.floor(image.range.tl.col)).to.equal(
            image.range.tl.nativeCol,
          )
        })
      })
      it('Should integer part of row equals nativeRow', function () {
        this.worksheet.getImages().forEach((image) => {
          expect(Math.floor(image.range.tl.row)).to.equal(
            image.range.tl.nativeRow,
          )
        })
      })
      it('Should anchor width equals to column width when custom', function () {
        const ws = this.worksheet

        ws.getImages().forEach((image) => {
          const col = ws.getColumn(image.range.tl.nativeCol + 1)

          if (col.isCustomWidth) {
            expect(image.range.tl.colWidth).to.equal(
              Math.floor(col.width * 10000),
            )
          } else {
            expect(image.range.tl.colWidth).to.equal(640000)
          }
        })
      })
      it('Should anchor height equals to row height', function () {
        const ws = this.worksheet

        ws.getImages().forEach((image) => {
          const row = ws.getRow(image.range.tl.nativeRow + 1)

          if (row.height) {
            expect(image.range.tl.rowHeight).to.equal(
              Math.floor(row.height * 10000),
            )
          } else {
            expect(image.range.tl.rowHeight).to.equal(180000)
          }
        })
      })
    })

    describe('with image`s br anchor', () => {
      it('Should integer part of col equals nativeCol', function () {
        this.worksheet.getImages().forEach((image) => {
          expect(Math.floor(image.range.br.col)).to.equal(
            image.range.br.nativeCol,
          )
        })
      })
      it('Should integer part of row equals nativeRow', function () {
        this.worksheet.getImages().forEach((image) => {
          expect(Math.floor(image.range.br.row)).to.equal(
            image.range.br.nativeRow,
          )
        })
      })
      it('Should anchor width equals to column width when custom', function () {
        const ws = this.worksheet

        ws.getImages().forEach((image) => {
          const col = ws.getColumn(image.range.br.nativeCol + 1)

          if (col.isCustomWidth) {
            expect(image.range.br.colWidth).to.equal(
              Math.floor(col.width * 10000),
            )
          } else {
            expect(image.range.br.colWidth).to.equal(640000)
          }
        })
      })
      it('Should anchor height equals to row height', function () {
        const ws = this.worksheet

        ws.getImages().forEach((image) => {
          const row = ws.getRow(image.range.br.nativeRow + 1)

          if (row.height) {
            expect(image.range.br.rowHeight).to.equal(
              Math.floor(row.height * 10000),
            )
          } else {
            expect(image.range.br.rowHeight).to.equal(180000)
          }
        })
      })
    })
  })
  it('gives the same values as load()', async () => {
    const SHEET = 'xl/worksheets/sheet1.xml'
    const cells = [
      '<c r="B1" t="inlineStr"><is><r><t>rich </t></r>\n<r><t>text</t></r></is></c>',
      '<c r="C1" t="b"><f>TRUE</f><v>1</v></c>',
      '<c r="D1" t="e"><f>NA()</f><v>#N/A</v></c>',
      '<c r="E1" t="str"><f>"e"</f><v>e</v></c>',
      '<c r="G1"><f>A1+1</f><v>3</v></c>',
      '<c r="H1"><f>H2</f></c>',
      '<c r="I1" s="1"><f>TODAY()</f><v>43831</v></c>',
      '<c r="J1" t="inlineStr"><is><t>a</t><rPh sb="0" eb="1"><t>b</t></rPh><phoneticPr fontId="1"/></is></c>',
      '<c r="K1" s="1" t="str"><f>"n/a"</f><v>n/a</v><extLst><ext uri="x"/></extLst></c>',
      '<c r="L1" s="1" t="e"><f>NA()</f><v>#N/A</v></c><extLst><ext uri="x"/></extLst></row><row r="2"><c r="A2"><f>1</f><v>1</v></c>',
      // no value
      '<c r="B2" s="1"><f>TODAY()</f><v></v></c>',
      '<c r="C2" t="b"><f>TRUE</f><v></v></c>',
      '<c r="D2" t="e"><f>NA()</f><v></v></c>',
      '<c r="E2" s="1"><v></v></c>',
      // not a date, as its column is
      '<c r="M2"><v>5</v></c>',
    ]
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('s')
    ws.getColumn(13).numFmt = 'dd/mm/yyyy'
    ws.getCell('A1').value = new Date()
    const parts = unzipSync(await wb.xlsx.writeBuffer())
    const xml = strFromU8(parts[SHEET])
    parts[SHEET] = strToU8(xml.replace(/<c .*<\/c>/, cells.join('')))
    const buffer = Buffer.from(zipSync(parts))

    const values = {}
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from([buffer]),
      { sharedStrings: 'cache', styles: 'cache', worksheets: 'emit' },
    )
    for await (const worksheet of reader) {
      for await (const row of worksheet) {
        row.eachCell((cell) => {
          values[cell.address] = [cell.value, cell.formula]
        })
      }
    }

    const loaded = new ExcelJS.Workbook()
    await loaded.xlsx.load(buffer)
    const { B1, J1, M2, ...rest } = values
    expect([B1[0], J1[0], M2[0]]).to.deep.equal(['rich text', 'a', 5])
    expect(Object.keys(rest)).to.have.lengthOf(12)
    Object.entries(rest).forEach(([address, [value, formula]]) => {
      const cell = loaded.getWorksheet('s').getCell(address)
      expect(formula).to.equal(cell.formula)
      expect(value.result).to.deep.equal(cell.result)
    })
    expect(rest.K1[0].result).to.equal('n/a')
    expect(loaded.getWorksheet('s').getCell('J1').value).to.equal('a')
  })

  describe('with a spreadsheet containing a defined name that kinda looks like it contains a range', () => {
    it('should not crash', () => {
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx.read(
        fs.createReadStream('./spec/integration/data/bogus-defined-name.xlsx'),
      )
    })
  })
})
