const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')

const SHEET = 'xl/worksheets/sheet1.xml'
const BOOK = 'xl/workbook.xml'

// Each file has about 6 KB. With an object for each cell of the range, it takes
// minutes or more memory than there is to load and save it.
describe('huge ranges in a file', () => {
  const replace = (parts, part, search, replacement) => {
    const xml = strFromU8(parts[part])
    expect(xml.split(search)).to.have.lengthOf(2)
    parts[part] = strToU8(xml.split(search).join(replacement))
  }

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
    replace(parts, part, search, replacement)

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
    expect(pageSetup.printArea).to.equal('A:B')
    expect(await save(workbook, BOOK)).to.contain('!$A:$B<')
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

  describe('with large gaps below 60,000 rows', function () {
    this.timeout(5000)
    const far = []
    for (let row = 120000; row <= 1048576; row += 1030) far.push(row)

    it('loads the rows in no time', async () => {
      const rows = far.map((row) => `<row r="${row}"/>`).join('')
      const workbook = await load(
        SHEET,
        '</sheetData>',
        `${'<row/>'.repeat(60000)}${rows}</sheetData>`,
      )

      expect(workbook.getWorksheet('s').rowCount).to.equal(1048030)
    })

    it('loads and moves the cells of a name in no time', async () => {
      const cells = far.map((row) => `s!$A$${row}`)
      const name = ['s!$A$1:$A$60000', ...cells].join()
      const workbook = await load(BOOK, 's!$A$1<', `${name}<`)
      workbook.getWorksheet('s').insertRow(1, [])

      const { ranges } = workbook.definedNames.getRanges('n')
      expect(ranges).to.have.lengthOf(1 + far.length)
      expect(ranges).to.include('s!$A$120001')
    })
  })

  describe('after 1,000,000 cells for all ranges', () => {
    let workbook
    let saved
    before(async function () {
      this.timeout(10000)
      workbook = new ExcelJS.Workbook()
      ;['one', 'two', 'three'].forEach((name) => {
        const worksheet = workbook.addWorksheet(name)
        worksheet.mergeCells('B1:C1')
        worksheet.getCell('B1').value = name
        workbook.definedNames.add(`${name}!$E$1:$F$9`, name)
      })
      const validation = { type: 'whole', formulae: [1, 2] }
      workbook.getWorksheet('one').getCell('A1').dataValidation = validation

      const parts = unzipSync(await workbook.xlsx.writeBuffer())
      ;[1, 2, 3].forEach((id) => {
        const sheet = `xl/worksheets/sheet${id}.xml`
        replace(parts, sheet, 'Cell ref="B1:C1"', 'Cell ref="B1:C9"')
      })
      // the same 1,000 cells again and again, which is faster than others
      const ranges = [...Array(1000).fill('J1:S100'), 'H1:H9']
      const [element] = strFromU8(parts[SHEET]).match(
        /<dataValidation .*<\/dataValidation>/,
      )
      const elements = ranges.map((range) => element.replace('A1', range))
      replace(parts, SHEET, element, elements.join(''))

      workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(zipSync(parts))
      saved = unzipSync(await workbook.xlsx.writeBuffer())
    })

    it('keeps small merges in all worksheets', () => {
      workbook.eachSheet((worksheet) => {
        expect(worksheet.actualRowCount).to.equal(1)
        expect(worksheet.getRow(9).getCell('C').value).to.equal(worksheet.name)
      })
    })

    it('keeps small names', () => {
      workbook.definedNames.forEach((name, { address }) => {
        expect.fail(`${name} has an object for ${address}`)
      })
      const cell = workbook.getWorksheet('two').getCell('F9')
      expect(cell.names).to.deep.equal(['two'])
    })

    it('keeps small data validations', () => {
      const worksheet = workbook.getWorksheet('one')
      expect(worksheet.dataValidations.model).to.include.keys('J1', 'H1:H9')
      expect(worksheet.getCell('H9').dataValidation.type).to.equal('whole')
    })

    it('saves them', () => {
      ;[1, 2, 3].forEach((id) => {
        const xml = strFromU8(saved[`xl/worksheets/sheet${id}.xml`])
        expect(xml).to.contain('<mergeCell ref="B1:C9"/>')
      })
      const xml = strFromU8(saved[SHEET])
      expect(xml).to.contain('sqref="H1:H9"').and.contain('sqref="J1:S100"')
      ;['one', 'two', 'three'].forEach((name) => {
        const range = `${name}!$E$1:$F$9`
        expect(strFromU8(saved[BOOK])).to.contain(
          `<definedName name="${name}">${range}</definedName>`,
        )
      })
    })
  })
})
