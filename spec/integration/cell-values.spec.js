const { Readable } = require('stream')

const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

const TEST_FILE_NAME = './spec/out/cell-values.test.xlsx'

describe('Values of cells in files', () => {
  it('keeps the type of a value with a link', async () => {
    const date = new Date(Date.UTC(2026, 0, 1))
    const texts = [1.5, true, date, 'text', 'Infinity', 'Invalid Date']
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Hello')
    const values = texts.map((text) => ({ text, hyperlink: 'http://a.com' }))
    ws.addRow(values)
    // these can't be saved with their own type
    ws.getCell('E1').value = { ...values[4], text: Infinity }
    ws.getCell('F1').value = { ...values[5], text: new Date(NaN) }

    const wb2 = new ExcelJS.Workbook()
    await wb2.xlsx.load(await wb.xlsx.writeBuffer())
    const row = wb2.getWorksheet('Hello').getRow(1)
    expect(row.values.slice(1)).to.deep.equal(values)
  })

  it('keeps an empty text that is stored in the cell', async () => {
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: TEST_FILE_NAME,
    })
    const ws = wb.addWorksheet('Hello')
    ws.addRow(['', 'b'])
    ws.commit()
    await wb.commit()

    const wb2 = new ExcelJS.Workbook()
    await wb2.xlsx.readFile(TEST_FILE_NAME)
    expect(wb2.getWorksheet('Hello').getCell('A1').value).to.equal('')
  })

  it('keeps all types of formula results, also in a cell with a date format', async () => {
    const date = new Date(Date.UTC(2026, 0, 1))
    const results = [{ error: '#N/A' }, 'none', '', true, false, 0]
    const results2 = [{ error: '#N/A' }, 'none', '', true, false, date]
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Hello')
    results.forEach((result, i) => {
      ws.getCell(1, i + 1).value = { formula: 'Z1', result }
      ws.getCell(2, i + 1).value = { formula: 'Z1', result: results2[i] }
      ws.getCell(2, i + 1).numFmt = 'yyyy-mm-dd'
    })
    await wb.xlsx.writeFile(TEST_FILE_NAME)

    const wb2 = new ExcelJS.Workbook()
    await wb2.xlsx.readFile(TEST_FILE_NAME)
    const read = (row) => results.map((_, i) => row.getCell(i + 1).value.result)
    const ws2 = wb2.getWorksheet('Hello')
    expect(read(ws2.getRow(1))).to.deep.equal(results)
    expect(read(ws2.getRow(2))).to.deep.equal(results2)

    const reader = new ExcelJS.stream.xlsx.WorkbookReader(TEST_FILE_NAME, {
      styles: 'cache',
    })
    for await (const worksheet of reader) {
      for await (const row of worksheet) {
        expect(read(row)).to.deep.equal(row.number === 1 ? results : results2)
      }
    }
  })

  it('reads dates that are stored as text, and blank cells with a type', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('Hello').getCell('A1').value = 1
    const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()))
    const name = 'xl/worksheets/sheet1.xml'
    files[name] = strToU8(
      strFromU8(files[name]).replace(
        /<sheetData>.*<\/sheetData>/,
        `<sheetData><row r="1">
          <c r="A1" t="d"><v>2026-01-01T12:00:00</v></c>
          <c r="B1" t="d"><f>A1</f><v>2026-01-01T12:00:00.000Z</v></c>
          <c r="C1" t="inlineStr" />
        </row></sheetData>`,
      ),
    )
    const file = Buffer.from(zipSync(files))
    const check = (row) => {
      const date = new Date(Date.UTC(2026, 0, 1, 12))
      expect(row.getCell('A').value).to.deep.equal(date)
      expect(row.getCell('B').result).to.deep.equal(date)
      expect(row.getCell('C').value).to.be.null()
    }

    const wb2 = new ExcelJS.Workbook()
    await wb2.xlsx.load(file)
    check(wb2.getWorksheet('Hello').getRow(1))

    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([file]))
    for await (const worksheet of reader) {
      for await (const row of worksheet) {
        check(row)
      }
    }
  })

  ;[false, true].forEach((date1904) => {
    it(`reads times that are stored as text, with date1904 = ${date1904}`, async () => {
      const wb = new ExcelJS.Workbook()
      wb.properties.date1904 = date1904
      const cell = wb.addWorksheet('Hello').getCell('A1')
      cell.value = 1
      cell.numFmt = 'hh:mm:ss'
      const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()))
      const name = 'xl/worksheets/sheet1.xml'
      files[name] = strToU8(
        strFromU8(files[name]).replace(
          /<c r="A1".*?<\/c>/,
          `<c r="A1" s="1" t="d"><v> 10:11:12 </v></c>
          <c r="B1" s="1" t="d"><f>A1</f><v>T10:11:12.5</v></c>
          <c r="C1" t="d"><v>12:00Z</v></c>`,
        ),
      )
      const file = Buffer.from(zipSync(files))
      const day = date1904 ? '1904-01-01' : '1899-12-30'
      const check = (row) => {
        expect(row.getCell('A').value.toJSON()).to.equal(`${day}T10:11:12.000Z`)
        expect(row.getCell('B').result.toJSON()).to.equal(
          `${day}T10:11:12.500Z`,
        )
        expect(row.getCell('C').value).to.equal(0.5)
      }

      const wb2 = new ExcelJS.Workbook()
      await wb2.xlsx.load(file)
      check(wb2.getWorksheet('Hello').getRow(1))

      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([file]),
        { styles: 'cache' },
      )
      const rows = []
      for await (const worksheet of reader) {
        for await (const row of worksheet) rows.push(row)
      }
      expect(rows).to.have.length(1)
      check(rows[0])
    })
  })
})
