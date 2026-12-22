const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

describe('files of a worksheet', () => {
  ;[
    'xl/a/xl/worksheets/sheet1.xml',
    'xl/worksheets/sheet1.xml1',
    'a/xl/tables/table1.xml',
    'xl/a/xl/tables/table1.xml',
    'xl/tables/table1.xml1',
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

  it('reads the shared strings from SharedStrings.xml', async () => {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('S').getCell('A1').value = 'a'
    const buffer = await workbook.xlsx.writeBuffer()
    const files = unzipSync(new Uint8Array(buffer))
    files['xl/SharedStrings.xml'] = files['xl/sharedStrings.xml']
    delete files['xl/sharedStrings.xml']
    await workbook.xlsx.load(zipSync(files))
    expect(workbook.getWorksheet('S').getCell('A1').value).to.equal('a')
  })

  ;['no relationships', 'no targets'].forEach((what) => {
    it(`reads a worksheet if its parts have ${what}`, async () => {
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('S')
      worksheet.getCell('A1').value = 1
      worksheet.addTable({
        name: 'T',
        ref: 'E1',
        columns: [{ name: 'b' }],
        rows: [[1]],
      })
      const imageId = workbook.addImage({
        buffer: strToU8('x'),
        extension: 'png',
      })
      worksheet.addImage(imageId, 'B2:C3')
      worksheet.addBackgroundImage(imageId)
      const buffer = await workbook.xlsx.writeBuffer()
      const files = unzipSync(new Uint8Array(buffer))
      const name = 'xl/worksheets/_rels/sheet1.xml.rels'
      if (what === 'no targets') {
        const text = strFromU8(files[name])
        files[name] = strToU8(text.replace(/ Target="[^"]*"/g, ''))
      } else {
        delete files[name]
      }
      await workbook.xlsx.load(zipSync(files))
      const loaded = workbook.getWorksheet('S')
      expect(loaded.getCell('A1').value).to.equal(1)
      expect(loaded.getCell('E2').value).to.equal(1)
      expect(loaded.getImages()).to.be.empty()
      expect(loaded.getBackgroundImageId()).to.be.undefined()
      expect(loaded.getTables()).to.be.empty()
    })
  })
})
