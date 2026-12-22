const { PassThrough } = require('stream')
const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')
const StreamBuf = verquire('utils/stream-buf')

// Public advisories of https://github.com/mateocallec/exceljs-hardened that need
// a crafted file or a whole workbook. The unit specs name the others.

// =============================================================================
// Helpers

const load = async (buffer) => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}

// Replaces text in one part of an xlsx file
const patch = (buffer, part, from, to) => {
  const parts = unzipSync(buffer)
  const xml = strFromU8(parts[part])
  expect(xml).to.match(from)
  parts[part] = strToU8(xml.replace(from, () => to))
  return zipSync(parts)
}

const createWorkbook = () => {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Sheet').getCell('A1').value = 1
  return workbook
}

// =============================================================================
// Tests

describe('Security advisories', () => {
  describe('GHSA-9vv6-5g3h-prg5: huge sheet id', () => {
    // From 4294967295 on, an id isn't an index of an array any more
    ;[0, 50000000, 4294967295].forEach((id) => {
      it(`reads and writes a sheet with the id ${id}`, async () => {
        const workbook = await load(
          patch(
            await createWorkbook().xlsx.writeBuffer(),
            'xl/workbook.xml',
            /sheetId="1"/,
            `sheetId="${id}"`,
          ),
        )
        expect(workbook.worksheets.map(({ name }) => name)).to.deep.equal([
          'Sheet',
        ])
        expect(workbook.getWorksheet().id).to.equal(id)
        expect(workbook.getWorksheet('Sheet').id).to.equal(id)

        workbook.addWorksheet('Another')
        const workbook2 = await load(await workbook.xlsx.writeBuffer())
        expect(
          workbook2.worksheets.map(({ id: id2, name }) => [id2, name]),
        ).to.deep.equal([
          [id, 'Sheet'],
          [1, 'Another'],
        ])
      })
    })

    it('leaves out sheets without a usable id, as before', async () => {
      const workbook = createWorkbook()
      ;['A', 'B', 'C'].forEach((name) => workbook.addWorksheet(name))
      const crafted = [
        [/sheetId="2"/, 'sheetId="abc"'],
        [/sheetId="3"/, 'sheetId="-1"'],
        // the worksheet is still in the file
        [/<sheet sheetId="4"[^>]*>/, ''],
      ].reduce(
        (buffer, [from, to]) => patch(buffer, 'xl/workbook.xml', from, to),
        await workbook.xlsx.writeBuffer(),
      )
      expect(
        (await load(crafted)).worksheets.map(({ name }) => name),
      ).to.deep.equal(['Sheet'])
    })
  })

  it('GHSA-cqmf-h7c5-g7xx: huge image anchor', async () => {
    const workbook = createWorkbook()
    workbook
      .getWorksheet('Sheet')
      .addImage(
        workbook.addImage({ buffer: Buffer.from('image'), extension: 'png' }),
        'B2:C3',
      )
    const huge = 1048576
    const crafted = patch(
      patch(
        await workbook.xlsx.writeBuffer(),
        'xl/drawings/drawing1.xml',
        /<xdr:col>1</,
        `<xdr:col>${huge}<`,
      ),
      'xl/drawings/drawing1.xml',
      /<xdr:row>1</,
      `<xdr:row>${huge}<`,
    )

    const check = (worksheet) => {
      const { tl } = worksheet.getImages()[0].range
      expect(tl.col).to.equal(huge)
      expect(tl.row).to.equal(huge)
      // only those of A1: reading the position made no others
      expect(worksheet.columns.length).to.equal(1)
      expect(worksheet.rowCount).to.equal(1)
    }
    const workbook2 = await load(crafted)
    check(workbook2.getWorksheet('Sheet'))
    const workbook3 = await load(await workbook2.xlsx.writeBuffer())
    check(workbook3.getWorksheet('Sheet'))
  })

  it('GHSA-4h28-922h-3f38: names of built-in members in a CSV', async () => {
    const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty']
    const stream = new PassThrough()
    stream.end(`${names.join(',')}\ntrue,#N/A`)

    const workbook = new ExcelJS.Workbook()
    await workbook.csv.read(stream, { sheetName: 'Sheet' })

    const worksheet = (
      await load(await workbook.xlsx.writeBuffer())
    ).getWorksheet('Sheet')
    expect(worksheet.getRow(1).values).to.deep.equal([, ...names])
    expect(worksheet.getRow(2).values).to.deep.equal([
      ,
      true,
      { error: '#N/A' },
    ])
  })

  describe('GHSA-xc5x-w9vh-g5g5: unreadable creation date', () => {
    ;['garbage', ''].forEach((date) => {
      it(`writes a workbook created "${date}"`, async () => {
        const workbook = await load(
          patch(
            await createWorkbook().xlsx.writeBuffer(),
            'docProps/core.xml',
            /(?<=<dcterms:created [^>]*>)[^<]+/,
            date,
          ),
        )
        expect(workbook.created).to.be.undefined()

        const workbook2 = await load(await workbook.xlsx.writeBuffer())
        expect(workbook2.created).to.be.a('date')
        expect(workbook2.getWorksheet('Sheet').getCell('A1').value).to.equal(1)
      })
    })
  })

  describe('GHSA-mj37-5928-xq9x: quote in a sheet name', () => {
    const name = "Rock 'n' roll"
    const fill = (workbook) => {
      const worksheet = workbook.addWorksheet(name)
      worksheet.pageSetup.printArea = 'A1:B2'
      worksheet.pageSetup.printTitlesRow = '1:1'
      worksheet.pageSetup.printTitlesColumn = 'A:A'
      worksheet.getCell('A1').value = 1
      worksheet.getCell('A1').name = 'one'
      return workbook
    }
    const check = (workbook) => {
      const worksheet = workbook.getWorksheet(name)
      expect(worksheet.pageSetup.printArea).to.equal('A1:B2')
      expect(worksheet.pageSetup.printTitlesRow).to.equal('1:1')
      expect(worksheet.pageSetup.printTitlesColumn).to.equal('A:A')
      expect(worksheet.getCell('A1').names).to.deep.equal(['one'])
      expect(workbook.definedNames.getRanges('one').ranges).to.deep.equal([
        "'Rock ''n'' roll'!$A$1",
      ])
    }

    it('is doubled in names, print areas and print titles', async () => {
      check(await load(await fill(new ExcelJS.Workbook()).xlsx.writeBuffer()))
    })

    it('is doubled by the streaming writer too', async () => {
      const stream = new StreamBuf()
      await fill(new ExcelJS.stream.xlsx.WorkbookWriter({ stream })).commit()
      check(await load(stream.read()))
    })

    it('does not make the streaming writer fail for a number as name', async () => {
      const stream = new StreamBuf()
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream })
      workbook.addWorksheet(2024).pageSetup.printArea = 'A1:B2'
      await workbook.commit()

      const worksheet = (await load(stream.read())).getWorksheet('2024')
      expect(worksheet.pageSetup.printArea).to.equal('A1:B2')
    })

    it('does not fail the load of a file that earlier versions wrote', async () => {
      const workbook = new ExcelJS.Workbook()
      workbook.addWorksheet("Bob's data").pageSetup.printArea = 'A1:B2'
      const { worksheets } = await load(
        patch(
          await workbook.xlsx.writeBuffer(),
          'xl/workbook.xml',
          /Bob&apos;&apos;s/,
          'Bob&apos;s',
        ),
      )
      expect(worksheets[0].name).to.equal("Bob's data")
      expect(worksheets[0].pageSetup.printArea).to.be.undefined()
    })

    it('does not reach the XML of a merge in the streaming writer', async () => {
      const stream = new StreamBuf()
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream })
      const worksheet = workbook.addWorksheet('Sheet')
      worksheet.mergeCells(1, 1, 2, 2, `x"/><injected/><mergeCell ref="`)
      worksheet.mergeCells('Sheet!C1:D2')
      await workbook.commit()

      expect(
        strFromU8(unzipSync(stream.read())['xl/worksheets/sheet1.xml']),
      ).to.contain(
        '<mergeCells count="2"><mergeCell ref="A1:B2"/><mergeCell ref="C1:D2"/></mergeCells>',
      )
    })
  })

  describe('GHSA-43fg-g866-rg5r: image extension', () => {
    const { Workbook, stream } = ExcelJS
    const create = {
      Workbook: () => new Workbook(),
      WorkbookWriter: () =>
        new stream.xlsx.WorkbookWriter({ stream: new StreamBuf() }),
    }
    Object.keys(create).forEach((writer) => {
      const add = (extension) =>
        create[writer]().addImage({ buffer: Buffer.from('image'), extension })

      it(`${writer} takes those of image files and types`, () => {
        ;['jpeg', 'GIF', 'svg+xml', 'x-emf', '.png'].forEach((extension) => {
          expect(add(extension)).to.equal(0)
        })
      })

      it(`${writer} refuses what means something in a path or in XML`, () => {
        ;['png/../../../evil', 'png"/><a b="'].forEach((extension) => {
          expect(() => add(extension)).to.throw(
            `Invalid image extension: ${extension}`,
          )
        })
        ;[...'/\\"\'&<>: \t\n\0'].forEach((character) => {
          expect(() => add(`png${character}`)).to.throw('Invalid image')
        })
      })
    })
  })
})
