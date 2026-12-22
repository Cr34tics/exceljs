const { strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

describe('names of worksheet files', () => {
  ;['a/xl/worksheets/sheet1.xml', 'xl/worksheets/sheet1.xml1'].forEach(
    (name) => {
      it(`doesn't take ${name} for a worksheet`, async () => {
        const workbook = new ExcelJS.Workbook()
        workbook.addWorksheet('S').getCell('A1').value = 1
        const buffer = await workbook.xlsx.writeBuffer()
        const files = unzipSync(new Uint8Array(buffer))
        files[name] = strToU8('this is not xml')
        await workbook.xlsx.load(zipSync(files))
        expect(workbook.getWorksheet('S').getCell('A1').value).to.equal(1)
      })
    },
  )
})
