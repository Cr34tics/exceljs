const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

const SHEET = 'xl/worksheets/sheet1.xml'
const BOOK = 'xl/workbook.xml'

// Each file has about 6 KB. With an object for each cell of the range, it takes
// minutes or more memory than there is to load and save it.
describe('huge ranges in a file', () => {
  // save a small workbook, replace something in its XML and load that
  const load = async (part, search, replacement) => {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('s')
    worksheet.getCell('A1').name = 'n'
    worksheet.getCell('D5').value = 5
    worksheet.getCell('E1').dataValidation = { type: 'whole', formulae: [1, 2] }
    worksheet.getColumn(1).width = 12
    worksheet.mergeCells('F1:G2')

    const parts = unzipSync(await workbook.xlsx.writeBuffer())
    const xml = strFromU8(parts[part])
    expect(xml.split(search)).to.have.lengthOf(2)
    parts[part] = strToU8(xml.split(search).join(replacement))

    const loaded = new ExcelJS.Workbook()
    await loaded.xlsx.load(zipSync(parts))
    return loaded
  }

  const save = async (workbook, part) =>
    strFromU8(unzipSync(await workbook.xlsx.writeBuffer())[part])

  const absolute = (range) => range.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')

  ;[
    ['the whole sheet', 'A1:XFD1048576'],
    ['three whole columns', 'B1:D1048576'],
    ['a hundred whole rows', 'A2:XFD101'],
  ].forEach(([title, range]) => {
    it(`keeps a merge of ${title}`, async () => {
      const workbook = await load(SHEET, 'ref="F1:G2"', `ref="${range}"`)
      const worksheet = workbook.getWorksheet('s')

      // the rows are those in the file, not those of the merge
      expect(worksheet.rowCount).to.equal(5)
      const [master] = range.split(':')
      expect(worksheet.getCell('C50').master.address).to.equal(master)

      worksheet.getRow(60).hidden = true
      const xml = await save(workbook, SHEET)
      expect(xml).to.contain(
        `<mergeCells count="1"><mergeCell ref="${range}"/></mergeCells>`,
      )
      expect(xml).to.contain('<row r="60" hidden="1"')
    })

    it(`keeps a name of ${title}`, async () => {
      const name = `s!${absolute(range)}`
      const workbook = await load(BOOK, 's!$A$1<', `${name}<`)

      const worksheet = workbook.getWorksheet('s')
      expect(worksheet.getCell('C50').names).to.deep.equal(['n'])

      expect(await save(workbook, BOOK)).to.contain(
        `<definedName name="n">${name}</definedName>`,
      )
    })

    it(`keeps a data validation of ${title}`, async () => {
      const workbook = await load(SHEET, 'sqref="E1"', `sqref="${range}"`)

      const worksheet = workbook.getWorksheet('s')
      expect(worksheet.getCell('C50').dataValidation.type).to.equal('whole')

      expect(await save(workbook, SHEET)).to.contain(`sqref="${range}"`)
    })
  })

  it('saves a merge that was made with a sheet name', async () => {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('s')
    worksheet.mergeCellsWithoutStyle('s!A1:B1048576')
    worksheet.getCell('C3').value = 3
    worksheet.getCell('D4').value = 4
    worksheet.getRow(5).height = 5
    worksheet.getRow(6).hidden = true

    const xml = await save(workbook, SHEET)
    expect(xml).to.contain('<mergeCell ref="A1:B1048576"/>')
    // the hidden row has no cells
    expect(xml).to.contain('<dimension ref="A1:D5"/>')
  })

  it('keeps a data validation up to the last column', async () => {
    const workbook = await load(SHEET, 'sqref="E1"', 'sqref="A2:XFD2"')

    expect(await save(workbook, SHEET)).to.contain('sqref="A2:XFD2"')
  })

  it('ends the columns at the last one', async () => {
    const workbook = await load(
      SHEET,
      '<col min="1" max="1"',
      '<col min="1" max="2000000000"',
    )

    expect(workbook.getWorksheet('s').columns).to.have.lengthOf(16384)
    expect(await save(workbook, SHEET)).to.contain('<col min="1" max="16384"')
  })

  it('keeps a print area of whole columns', async () => {
    const workbook = await load(
      BOOK,
      '<definedName name="n">s!$A$1<',
      '<definedName name="_xlnm.Print_Area" localSheetId="0">s!$A:$B<',
    )

    const { pageSetup } = workbook.getWorksheet('s')
    expect(pageSetup.printArea).to.equal('A1:B1048576')
    expect(await save(workbook, BOOK)).to.contain('!$A$1:$B$1048576<')
  })

  it('keeps names in the last row', async () => {
    const names = [...Array(200)].map(
      (_, i) => `<definedName name="n${i}">s!$A$1048576</definedName>`,
    )
    const workbook = await load(
      BOOK,
      '<definedName name="n">s!$A$1</definedName>',
      names.join(''),
    )

    expect(await save(workbook, BOOK)).to.contain(names.join(''))
  })

  it('skips a name after the last row', async () => {
    const workbook = await load(BOOK, 's!$A$1<', 's!$A$4294967290<')

    expect(workbook.definedNames.model).to.deep.equal([])
    expect(await save(workbook, BOOK)).to.not.contain('<definedName ')
  })
  ;[
    ['row', '<row r="5"', '<row r="4294967295"', 4294967295],
    ['merge', 'ref="F1:G2"', 'ref="F1:G1048577"', 1048577],
  ].forEach(([title, search, replacement, row]) => {
    it(`does not load a ${title} after the last row`, async () => {
      const error = await load(SHEET, search, replacement).catch((e) => e)

      expect(error).to.be.an('error')
      expect(error.message).to.equal(
        `Row ${row} is out of bounds. Excel supports rows from 1 to 1048576`,
      )
    })
  })
})
