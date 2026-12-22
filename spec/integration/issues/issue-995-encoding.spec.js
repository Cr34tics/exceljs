const fs = require('fs')

const ExcelJS = verquire('exceljs')

const TEST_CSV_FILE_NAME = './spec/out/issue-995-encoding.test.csv'
const HEBREW_TEST_STRING = 'משהו שכתוב בעברית'

describe('github issues', () => {
  it('issue 995 - encoding option works fine', () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('wheee')
    ws.getCell('A1').value = HEBREW_TEST_STRING

    const options = {
      encoding: 'UTF-8',
    }
    return wb.csv
      .writeFile(TEST_CSV_FILE_NAME, options)
      .then(() => {
        const ws2 = new ExcelJS.Workbook()
        return ws2.csv.readFile(TEST_CSV_FILE_NAME, options)
      })
      .then((ws2) => {
        expect(ws2.getCell('A1').value).to.equal(HEBREW_TEST_STRING)
      })
  }).timeout(6000)

  it('issue 995 - writes a file in the given encoding', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('wheee').addRow(['é', 1])
    await wb.csv.writeFile(TEST_CSV_FILE_NAME, { encoding: 'latin1' })
    expect(fs.readFileSync(TEST_CSV_FILE_NAME, 'latin1')).to.equal('é,1')
  })
})
