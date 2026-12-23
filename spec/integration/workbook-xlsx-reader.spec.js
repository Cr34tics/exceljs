const fs = require('fs')
const { PassThrough, Readable } = require('stream')
const consumers = require('stream/consumers')
const zlib = require('zlib')
const { strFromU8, strToU8 } = require('fflate')

const testutils = require('../utils/index')
const { rezip, zipOfDeflated } = require('../utils/zip-fixtures')

const ExcelJS = verquire('exceljs')

const TEST_FILE_NAME = './spec/out/wb.test.xlsx'

// A workbook whose only worksheet has the XML `content`
async function workbookOf(content) {
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('sheet')
  return rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) => ({
    ...files,
    'xl/worksheets/sheet1.xml': strToU8(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${content}</worksheet>`,
    ),
  }))
}

// Streams a workbook's worksheet: resolves with the widths of its columns as
// its first row arrives, and its values by address
async function streamWorksheet(buffer) {
  let widths
  const values = {}
  for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
    Readable.from([buffer]),
  )) {
    for await (const row of worksheet) {
      widths = widths || worksheet.columns.map((column) => column.width)
      row.eachCell((cell) => {
        values[cell.address] = cell.value
      })
    }
  }
  return { widths, values }
}

async function loadWorksheet(buffer) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  return wb.getWorksheet('sheet')
}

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
  describe('with a spreadsheet containing a defined name that kinda looks like it contains a range', () => {
    it('should not crash', () => {
      const workbook = new ExcelJS.Workbook()
      return workbook.xlsx.read(
        fs.createReadStream('./spec/integration/data/bogus-defined-name.xlsx'),
      )
    })
  })

  describe('with the columns of a streamed worksheet', () => {
    const ROW = '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>'

    it('should have the widths xlsx.load reads, by the first row', async () => {
      const buffer = await workbookOf(
        // one without a width of its own gets the default
        `<cols><col min="1" max="1" width="20"/><col min="3" max="4" width="33"/><col min="5" max="5" hidden="1"/><col min="6" max="6" width=""/></cols>${ROW}`,
      )
      const { widths } = await streamWorksheet(buffer)
      expect(widths).to.deep.equal([20, undefined, 33, 33, 9, 0])
      const loaded = await loadWorksheet(buffer)
      expect(loaded.columns.map((column) => column.width)).to.deep.equal(widths)
    })

    it('should have them too if defined out of order, or twice', async () => {
      const buffer = await workbookOf(
        `<cols><col min="2" max="2" width="33"/><col min="1" max="3" width="20"/></cols>${ROW}`,
      )
      const { widths } = await streamWorksheet(buffer)
      // the first to reach a column counts, by where they start
      expect(widths).to.deep.equal([20, 20, 20])
      const loaded = await loadWorksheet(buffer)
      expect(loaded.columns.map((column) => column.width)).to.deep.equal(widths)
    })

    it('should be null until the first row, and made anew then', async () => {
      const buffer = await workbookOf(
        `<cols><col min="1" max="1" width="20"/></cols>${ROW}`,
      )
      let rows = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        expect(worksheet.columns).to.equal(null)
        // got too soon, it never gets its width
        const early = worksheet.getColumn('A')
        for await (const row of worksheet) {
          rows += row.number
          expect(worksheet.getColumn('A').width).to.equal(20)
          expect(early.width).to.equal(undefined)
        }
      }
      expect(rows).to.equal(1)
    })

    it('should stop at the last column a worksheet can have', async () => {
      // A crafted file can claim billions. (These are few enough that a reader
      // that made them all would fail this, not run out of memory.)
      const { widths } = await streamWorksheet(
        await workbookOf(
          `<cols><col min="2" max="2" width="33"/><col min="16384" max="20000" width="20"/></cols>${ROW}`,
        ),
      )
      expect(widths).to.have.length(16384)
      expect(widths.slice(0, 3)).to.deep.equal([undefined, 33, undefined])
      expect(widths[16383]).to.equal(20)
      // none for one past it
      const past = await streamWorksheet(
        await workbookOf(
          `<cols><col min="1" max="1" width="20"/><col min="30000" max="30001" width="33"/></cols>${ROW}`,
        ),
      )
      expect(past.widths).to.deep.equal([20])
    })

    it('should be made only as far as they are asked for', async () => {
      // each of a small file's sheets, of which there can be thousands, can
      // define all of them
      const buffer = await workbookOf(
        `<cols><col min="1" max="16384" width="20"/></cols>${ROW}`,
      )
      let rows = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        for await (const row of worksheet) {
          rows++
          expect(row.getCell('A').value).to.equal(1)
          expect(worksheet._columns).to.have.length(1)
          expect(worksheet.getColumn('C').width).to.equal(20)
          expect(worksheet._columns).to.have.length(3)
          expect(worksheet.columns).to.have.length(16384)
        }
      }
      expect(rows).to.equal(1)
    })

    it('should take no more definitions than it can use', async () => {
      // a crafted file can have millions, to be sorted and kept
      const buffer = await workbookOf(
        `<cols>${'<col min="1" max="1" width="20"/>'.repeat(16384)}<col min="2" max="2" width="33"/></cols>${ROW}`,
      )
      let rows = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        for await (const row of worksheet) rows += row.number
        expect(worksheet._definitions.cols).to.have.length(1)
        expect(worksheet.columns).to.have.length(1)
        expect(worksheet.columns[0].width).to.equal(20)
      }
      expect(rows).to.equal(1)
    })

    it('should be those of the first <cols> only', async () => {
      const { widths } = await streamWorksheet(
        await workbookOf(
          `<cols><col min="1" max="1" width="20"/></cols><cols><col min="1" max="2" width="33"/></cols>${ROW}`,
        ),
      )
      expect(widths).to.deep.equal([20])
    })
  })

  describe('with a streamed worksheet whose XML is indented', () => {
    const CELLS = `
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr">
        <is>
          <t>abc</t>
        </is>
      </c>
      <c r="B1" t="inlineStr">
        <is>
          <t xml:space="preserve"> a &amp; b </t>
        </is>
      </c>
      <c r="C1" t="str">
        <v>abc</v>
      </c>
      <c r="D1" t="str">
        <f>"x"</f>
        <v>x</v>
      </c>
      <c r="E1">
        <f>1+1</f>
        <v>2</v>
      </c>
      <c r="F1" t="e">
        <v>#N/A</v>
      </c>
      <c r="G1" t="b">
        <v>1</v>
      </c>
      <c r="H1">
        <v>1.5</v>
      </c>
    </row>
  </sheetData>
`

    it('should not take the indentation as part of the values', async () => {
      const buffer = await workbookOf(CELLS)
      const { values } = await streamWorksheet(buffer)
      expect(values).to.deep.equal({
        A1: 'abc',
        B1: ' a & b ',
        C1: 'abc',
        D1: { formula: '"x"', result: 'x' },
        E1: { formula: '1+1', result: 2 },
        F1: { error: '#N/A' },
        G1: true,
        H1: 1.5,
      })
      const loaded = await loadWorksheet(buffer)
      Object.keys(values).forEach((address) => {
        expect(loaded.getCell(address).value).to.deep.equal(values[address])
      })
    })

    it('should not take the indentation as part of the shared strings', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['a', 'b', 'c'])
      const buffer = rezip(
        Buffer.from(await wb.xlsx.writeBuffer()),
        (files) => ({
          ...files,
          'xl/sharedStrings.xml':
            strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">
  <si>
    <t>abc</t>
  </si>
  <si>
    <t xml:space="preserve"> a &amp; b </t>
  </si>
  <si>
    <r>
      <t>plain</t>
    </r>
    <r>
      <rPr>
        <b/>
      </rPr>
      <t xml:space="preserve"> bold</t>
    </r>
  </si>
</sst>
`),
        }),
      )
      const { values } = await streamWorksheet(buffer)
      expect(Object.values(values)).to.deep.equal([
        'abc',
        ' a & b ',
        {
          richText: [
            { text: 'plain' },
            { font: { bold: true }, text: ' bold' },
          ],
        },
      ])
      const loaded = await loadWorksheet(buffer)
      Object.keys(values).forEach((address) => {
        expect(loaded.getCell(address).value).to.deep.equal(values[address])
      })
    })

    it('should read an empty inline string as empty', async () => {
      const { values } = await streamWorksheet(
        await workbookOf(`
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr">
        <is/>
      </c>
      <c r="B1" t="inlineStr">
        <is>
          <t/>
        </is>
      </c>
      <c r="C1" t="inlineStr">
        <is>
        </is>
      </c>
    </row>
  </sheetData>
`),
      )
      expect(values).to.deep.equal({ A1: '', B1: '', C1: '' })
    })
  })

  describe('with strings as other writers store them, streamed', () => {
    const RUNS = `<r><t xml:space="preserve">a </t></r>
      <r><rPr><b/><i/><strike/><outline/><shadow/><u val="double"/><vertAlign val="superscript"/><sz val="11"/><color rgb="FFFF0000"/><rFont val="MS Pゴシック"/><family val="3"/><charset val="128"/><scheme val="minor"/></rPr><t>b</t></r>
      <r><rPr><color theme="1" tint="-0.25"/></rPr><t>c</t></r>
      <r><rPr><color indexed="8"/></rPr><t>_x000D_</t></r>`
    const PHONETIC =
      '<rPh sb="0" eb="2"><t>ヤクワリ</t></rPh><phoneticPr fontId="1"/>'
    const RICH_TEXT = {
      richText: [
        { text: 'a ' },
        {
          font: {
            bold: true,
            italic: true,
            strike: true,
            outline: true,
            shadow: true,
            underline: 'double',
            vertAlign: 'superscript',
            size: 11,
            color: { argb: 'FFFF0000' },
            name: 'MS Pゴシック',
            family: 3,
            charset: 128,
            scheme: 'minor',
          },
          text: 'b',
        },
        { font: { color: { theme: 1, tint: -0.25 } }, text: 'c' },
        { font: { color: { indexed: 8 } }, text: '\r' },
      ],
    }

    async function loadValues(buffer) {
      const values = {}
      const worksheet = await loadWorksheet(buffer)
      worksheet.eachRow((row) => {
        row.eachCell((cell) => {
          values[cell.address] = cell.value
        })
      })
      return values
    }

    it('should read shared strings as xlsx.load does', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['a', 'b', 'c', 'd', 'e'])
      const strings = [
        RUNS + PHONETIC,
        `<t>役割</t>${PHONETIC}`,
        '<t>one_x000D_\ntwo</t>',
        '<t/>',
        '',
      ]
      const buffer = rezip(
        Buffer.from(await wb.xlsx.writeBuffer()),
        (files) => ({
          ...files,
          'xl/sharedStrings.xml': strToU8(
            `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((string) => `<si>${string}</si>`).join('')}</sst>`,
          ),
        }),
      )
      const { values } = await streamWorksheet(buffer)
      expect(values).to.deep.equal({
        A1: RICH_TEXT,
        B1: '役割',
        C1: 'one\r\ntwo',
        D1: '',
        E1: '',
      })
      expect(await loadValues(buffer)).to.deep.equal(values)
    })

    it('should read inline strings as xlsx.load does', async () => {
      const buffer = await workbookOf(
        `<sheetData><row r="1"><c r="A1" t="inlineStr"><is>${RUNS}</is></c><c r="B1" t="inlineStr"><is><t>&amp;lt;_x000D_</t></is></c><c r="C1" t="str"><v>&amp;lt;_x000D_</v></c><c r="D1" t="str"><f>E1</f><v>&amp;lt;_x000D_</v></c><c r="E1"><v>1</v></c></row></sheetData>`,
      )
      const { values } = await streamWorksheet(buffer)
      expect(values).to.deep.equal({
        A1: RICH_TEXT,
        B1: '&lt;\r',
        C1: '&lt;\r',
        D1: { formula: 'E1', result: '&lt;\r' },
        E1: 1,
      })
      expect(await loadValues(buffer)).to.deep.equal(values)
    })

    // (xlsx.load loses the cells that follow one)
    it('should leave the phonetic reading out of inline strings', async () => {
      const { values } = await streamWorksheet(
        await workbookOf(
          `<sheetData><row r="1"><c r="A1" t="inlineStr"><is>${RUNS}${PHONETIC}</is></c><c r="B1" t="inlineStr"><is><t>役割</t>${PHONETIC}</is></c><c r="C1"><v>1</v></c></row></sheetData>`,
        ),
      )
      expect(values).to.deep.equal({ A1: RICH_TEXT, B1: '役割', C1: 1 })
    })
  })

  describe('with rows streamed to another workbook', () => {
    ;[true, false].forEach((useSharedStrings) => {
      it(`should keep every text with useSharedStrings: ${useSharedStrings}`, async () => {
        const values = [
          'one\r\ntwo',
          '_x000D_ &lt; <b>',
          { richText: [{ text: 'a\r' }, { font: { bold: true }, text: 'b' }] },
          { richText: [{ text: 'c' }] },
          { formula: 'A1', result: 'one\r\ntwo _x000D_' },
        ]
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet').addRow(values)
        const stream = new PassThrough()
        const copied = consumers.buffer(stream)
        const writer = new ExcelJS.stream.xlsx.WorkbookWriter({
          stream,
          useSharedStrings,
        })
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([Buffer.from(await wb.xlsx.writeBuffer())]),
        )) {
          const copy = writer.addWorksheet(worksheet.name)
          for await (const row of worksheet) {
            copy.addRow(row.values.slice(1)).commit()
          }
          copy.commit()
        }
        await writer.commit()
        const { values: loaded } = (await loadWorksheet(await copied)).getRow(1)
        expect(loaded.slice(1)).to.deep.equal(values)
      })
    })
  })

  describe('with absolute targets in the workbook rels', () => {
    it('should give streamed worksheets the ids, names and states xlsx.load does', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('first', { state: 'hidden' })
      wb.addWorksheet('second')
      const rels = 'xl/_rels/workbook.xml.rels'
      const buffer = rezip(
        Buffer.from(await wb.xlsx.writeBuffer()),
        (files) => ({
          ...files,
          [rels]: strToU8(
            strFromU8(files[rels]).replaceAll('Target="', 'Target="/xl/'),
          ),
        }),
      )
      const sheetOf = ({ id, name, state }) => ({ id, name, state })
      const streamed = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        streamed.push(sheetOf(worksheet))
      }
      expect(streamed).to.deep.equal([
        { id: 1, name: 'first', state: 'hidden' },
        { id: 2, name: 'second', state: 'visible' },
      ])
      const loaded = new ExcelJS.Workbook()
      await loaded.xlsx.load(buffer)
      expect(loaded.worksheets.map(sheetOf)).to.deep.equal(streamed)
    })
  })

  describe('with a part it does not read that is too long for a string', () => {
    it('should load', async function () {
      this.timeout(20000)
      // 513 MiB of zeros, deflated one MiB at a time
      const size = 1024 * 1024
      const deflated = zlib.deflateRawSync(Buffer.alloc(size), {
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
      })
      const end = zlib.deflateRawSync(Buffer.alloc(0))
      await new ExcelJS.Workbook().xlsx.load(
        zipOfDeflated(
          'customXml/item1.bin',
          Buffer.concat([...Array(513).fill(deflated), end]),
          513 * size,
        ),
      )
    })
  })
})
