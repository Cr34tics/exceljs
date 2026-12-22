const { strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

describe('files of a worksheet', () => {
  ;[
    'xl/a/xl/worksheets/sheet1.xml',
    'xl/worksheets/sheet1.xml1',
    'a/xl/tables/table1.xml',
    'xl/a/xl/worksheets/_rels/sheet1.xml.rels',
    'xl/worksheets/_rels/sheet1.xml.rels1',
  ].forEach((name) => {
    it(`doesn't take ${name} for a part of a worksheet`, async () => {
      const workbook = new ExcelJS.Workbook()
      workbook.addWorksheet('S').getCell('A1').value = 1
      const buffer = await workbook.xlsx.writeBuffer()
      const files = unzipSync(new Uint8Array(buffer))
      files[name] = strToU8('this is not xml')
      await workbook.xlsx.load(zipSync(files))
      expect(workbook.getWorksheet('S').getCell('A1').value).to.equal(1)
    })
  })

  it('reads a worksheet whose drawing has no relationship', async () => {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('S')
    worksheet.getCell('A1').value = 1
    const imageId = workbook.addImage({
      buffer: strToU8('x'),
      extension: 'png',
    })
    worksheet.addImage(imageId, 'B2:C3')
    const buffer = await workbook.xlsx.writeBuffer()
    const files = unzipSync(new Uint8Array(buffer))
    delete files['xl/worksheets/_rels/sheet1.xml.rels']
    await workbook.xlsx.load(zipSync(files))
    expect(workbook.getWorksheet('S').getCell('A1').value).to.equal(1)
    expect(workbook.getWorksheet('S').getImages()).to.be.empty()
  })
})
