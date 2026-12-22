const { Readable } = require('stream')

const { strFromU8, unzipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

const date = new Date(Date.UTC(2023, 2, 15))

// value, number format in the file, number format that is read
const cells = [
  [5000000, '0.0,,\\M', '0.0,,\\M'],
  [0.5, '0\\%', '0\\%'],
  [1225, '00\\/00', '00\\/00'],
  [5, '0"d"', '0"d"'],
  [5, '0[d', '0[d'],
  [date, '\\"d\\"', '\\"d\\"'],
  [date, 'yyyy\\-mm\\-dd', 'yyyy-mm-dd'],
]
const expected = cells.map(([value, , numFmt]) => ({ value, numFmt }))

describe('Backslashes in number formats', () => {
  let buffer

  before(async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('blort')
    cells.forEach(([value, numFmt]) => {
      ws.addRow([value]).getCell(1).numFmt = numFmt
    })
    buffer = await wb.xlsx.writeBuffer()
  })

  it('are read by load()', async () => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)

    const read = []
    wb.getWorksheet('blort').eachRow((row) => {
      const { value, numFmt } = row.getCell(1)
      read.push({ value, numFmt })
    })
    expect(read).to.deep.equal(expected)
  })

  it('are read by the streaming reader', async () => {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from([buffer]),
      { styles: 'cache' },
    )

    const read = []
    reader.on('worksheet', (ws) =>
      ws.on('row', (row) => {
        const { value, numFmt } = row.getCell(1)
        read.push({ value, numFmt })
      }),
    )
    await reader.read()
    expect(read).to.deep.equal(expected)
  })

  it('are saved again', async () => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)

    const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()))
    const styles = strFromU8(files['xl/styles.xml'])
    expect(styles).to.include('formatCode="0.0,,\\M"')
    expect(styles).to.include('formatCode="0\\%"')
  })
})
