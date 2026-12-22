const { PassThrough, Readable } = require('stream')
const { unzipSync } = require('fflate')

const { load, patch, read } = require('../utils/patch-xlsx')

const ExcelJS = verquire('exceljs')
const StreamBuf = verquire('utils/stream-buf')

const WORKBOOK = 'xl/workbook.xml'
const SHEET = 'xl/worksheets/sheet1.xml'
const TABLE = 'xl/tables/table1.xml'
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const write = async (fill) => {
  const workbook = new ExcelJS.Workbook()
  fill(workbook)
  return workbook.xlsx.writeBuffer()
}

const stream = async (fill) => {
  const target = new StreamBuf()
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: target })
  fill(workbook)
  await workbook.commit()
  return target.read()
}

// Resolves to the error of a promise
const errorOf = (promise) =>
  promise.then(
    () => undefined,
    (error) => error,
  )

describe('Round trips', () => {
  describe('print areas and titles', () => {
    const definedNames = (xml) =>
      [...xml.matchAll(/<definedName [^>]*>([^<]*)/g)].map(([, text]) =>
        text.replace(/&apos;/g, "'"),
      )

    ;[
      ['A1:B2', "'S'!$A$1:$B$2"],
      ['A1:B2&&D4:E5', "'S'!$A$1:$B$2,'S'!$D$4:$E$5"],
      ['A1', "'S'!$A$1"],
      ['A:C', "'S'!$A:$C"],
      ['1:3', "'S'!$1:$3"],
    ].forEach(([printArea, expected]) => {
      it(`keeps the print area ${printArea}`, async () => {
        const buffer = await write((workbook) => {
          workbook.addWorksheet('S').pageSetup.printArea = printArea
        })
        expect(definedNames(read(buffer, WORKBOOK))).to.deep.equal([expected])
        const workbook = await load(buffer)
        expect(workbook.worksheets[0].pageSetup.printArea).to.equal(printArea)
      })
    })

    it('takes one row, one column and absolute references', async () => {
      const buffer = await write((workbook) => {
        Object.assign(workbook.addWorksheet('S').pageSetup, {
          printArea: '$A$1:$B$2',
          printTitlesRow: '1',
          printTitlesColumn: 'A',
        })
      })
      expect(definedNames(read(buffer, WORKBOOK))).to.deep.equal([
        "'S'!$A$1:$B$2",
        "'S'!$A:$A,'S'!$1:$1",
      ])
    })

    it('reads the areas of earlier versions, and no formula', async () => {
      const readArea = async (names) => {
        const buffer = patch(
          await write((workbook) => {
            workbook.addWorksheet('S').pageSetup.printArea = 'A1'
          }),
          WORKBOOK,
          /<definedName .*<\/definedName>/,
          names
            .map(
              (text) =>
                `<definedName name="_xlnm.Print_Area" localSheetId="0">${text}</definedName>`,
            )
            .join(''),
        )
        return (await load(buffer)).worksheets[0].pageSetup.printArea
      }
      expect(await readArea(['S!$A1:$B2', 'S!$D4:$E5'])).to.equal(
        'A1:B2&&D4:E5',
      )
      expect(await readArea(['OFFSET(S!$A$1,0,0,2,2)'])).to.be.undefined()
      expect(await readArea(['S!$ANaN:$CNaN'])).to.be.undefined()
      expect(await readArea(['S!#REF!'])).to.be.undefined()
    })
  })

  describe('sheets of a file', () => {
    ;['History', 'x'.repeat(32), "'quoted'", 'a/b'].forEach((name) => {
      it(`keeps the name ${name}`, async () => {
        const buffer = patch(
          await write((workbook) => workbook.addWorksheet('S')),
          WORKBOOK,
          /name="S"/,
          `name="${name}"`,
        )
        const workbook = await load(
          await (await load(buffer)).xlsx.writeBuffer(),
        )
        expect(workbook.worksheets.map((ws) => ws.name)).to.deep.equal([name])
      })
    })

    it('keeps two sheets with the same id', async () => {
      const buffer = patch(
        await write((workbook) => {
          ;['a', 'b', 'c'].forEach((name) => {
            workbook.addWorksheet(name).getCell('A1').value = name
          })
        }),
        WORKBOOK,
        /sheetId="2"/,
        'sheetId="1"',
      )
      const { worksheets } = await load(
        await (await load(buffer)).xlsx.writeBuffer(),
      )
      expect(
        worksheets.map((ws) => [ws.name, ws.getCell('A1').value]),
      ).to.deep.equal([
        ['a', 'a'],
        ['b', 'b'],
        ['c', 'c'],
      ])
    })

    it('keeps the names of cells on a sheet with commas in its name', async () => {
      const workbook = await load(
        await write((wb) => {
          wb.addWorksheet('a,,b').getCell('A1').name = 'x'
        }),
      )
      expect(workbook.worksheets[0].getCell('A1').names).to.deep.equal(['x'])
    })
  })

  describe('tables', () => {
    const addTable = (workbook, options) =>
      workbook.addWorksheet('S').addTable({
        name: 'Sales',
        ref: 'A1',
        columns: [{ name: 'x' }, { name: 2024, filterButton: true }],
        rows: [['a', 1]],
        ...options,
      })

    it('keeps the header row of a table that Excel wrote', async () => {
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(
        './spec/integration/data/test-issue-1669.xlsx',
      )
      expect(workbook.worksheets[0].getTable('Table1').headerRow).to.be.true()
      expect(read(await workbook.xlsx.writeBuffer(), TABLE)).to.contain(
        'headerRowCount="1"',
      )
    })

    it('has a filter only with a header row', async () => {
      const filter = async (headerRow) =>
        read(
          await write((workbook) => addTable(workbook, { headerRow })),
          TABLE,
        ).includes('<autoFilter')
      expect(await filter(true)).to.be.true()
      expect(await filter(false)).to.be.false()
    })

    it('has text in all cells of the header', async () => {
      const workbook = await load(await write((wb) => addTable(wb)))
      expect(workbook.worksheets[0].getCell('B1').value).to.equal('2024')
    })
  })

  describe('conditional formats', () => {
    const FORMAT = /<conditionalFormatting.*<\/conditionalFormatting>/

    ;[
      '<cfRule type="containsText" dxfId="0" priority="1" text="x"><formula>NOT(ISERROR(SEARCH(&quot;x&quot;,A1)))</formula></cfRule>',
      '<cfRule type="notContainsText" dxfId="0" priority="1" operator="notContains" text="x"><formula>ISERROR(SEARCH(&quot;x&quot;,A1))</formula></cfRule>',
      '<cfRule type="beginsWith" dxfId="0" priority="1" operator="beginsWith" text="x"><formula>LEFT(A1,1)=&quot;x&quot;</formula></cfRule>',
      '<cfRule type="endsWith" dxfId="0" priority="1" operator="endsWith" text="x"><formula>RIGHT(A1,1)=&quot;x&quot;</formula></cfRule>',
      '<cfRule type="duplicateValues" dxfId="0" priority="1"/>',
      '<cfRule type="uniqueValues" dxfId="0" priority="1"/>',
    ].forEach((rule) => {
      it(`keeps ${rule.match(/type="(\w+)"/)[1]}`, async () => {
        const format = `<conditionalFormatting sqref="A1:A3">${rule}</conditionalFormatting>`
        const buffer = patch(
          await write((workbook) => {
            workbook.addWorksheet('S').addConditionalFormatting({
              ref: 'A1:A3',
              rules: [
                {
                  type: 'expression',
                  formulae: ['TRUE'],
                  style: { font: { bold: true } },
                },
              ],
            })
          }),
          SHEET,
          FORMAT,
          format,
        )
        const saved = await (await load(buffer)).xlsx.writeBuffer()
        expect(read(saved, SHEET).match(FORMAT)[0]).to.equal(format)
      })
    })
  })

  describe('images', () => {
    const images = (buffer) =>
      Object.entries(unzipSync(buffer))
        .filter(([name]) => name.startsWith('xl/media/'))
        .map(([name, data]) => [name, Buffer.from(data).toString('base64')])

    it('takes an extension with a dot', async () => {
      const workbook = await load(
        await write((wb) => {
          const id = wb.addImage({
            buffer: Buffer.from(PNG, 'base64'),
            extension: '.png',
          })
          wb.addWorksheet('S').addImage(id, 'B2:C3')
        }),
      )
      expect(workbook.worksheets[0].getImages().length).to.equal(1)
    })

    it('decodes base64 in both writers', async () => {
      const fill = (workbook) => {
        const worksheet = workbook.addWorksheet('S')
        ;[PNG, `data:image/png;base64,${PNG}`].forEach((base64) => {
          worksheet.addBackgroundImage(
            workbook.addImage({ base64, extension: 'png' }),
          )
        })
      }
      expect(images(await write(fill))).to.deep.equal([
        ['xl/media/image1.png', PNG],
        ['xl/media/image2.png', PNG],
      ])
      expect(images(await stream(fill))).to.deep.equal([
        ['xl/media/image0.png', PNG],
        ['xl/media/image1.png', PNG],
      ])
    })

    it('rejects a file that is missing in both writers', async () => {
      const fill = (workbook) =>
        workbook.addImage({ filename: './missing.png', extension: 'png' })
      expect((await errorOf(write(fill))).code).to.equal('ENOENT')
      expect((await errorOf(stream(fill))).code).to.equal('ENOENT')
    })
  })

  describe('CSV', () => {
    const readRow = async (text) =>
      (await new ExcelJS.Workbook().csv.read(Readable.from([text])))
        .getRow(1)
        .values.slice(1)

    it('makes numbers of numbers only', async () => {
      expect(
        await readRow(
          '1,-3e2, 4 ,.5,007,-Infinity,Infinity,  ,\t,0x1F,0b11,NaN',
        ),
      ).to.deep.equal([
        1,
        -300,
        4,
        0.5,
        7,
        '-Infinity',
        'Infinity',
        '  ',
        '\t',
        '0x1F',
        '0b11',
        'NaN',
      ])
    })

    it('reads the booleans of Excel', async () => {
      expect(await readRow('TRUE,FALSE,true,false,True')).to.deep.equal([
        true,
        false,
        true,
        false,
        'True',
      ])
    })

    it('rejects if the stream or file fails', async () => {
      const { csv } = new ExcelJS.Workbook()
      const failing = () =>
        new PassThrough({
          read() {
            this.destroy(new Error('gone'))
          },
          write(chunk, encoding, callback) {
            callback(new Error('gone'))
          },
        })
      csv.workbook.addWorksheet('S').addRow([1])
      expect((await errorOf(csv.write(failing()))).message).to.equal('gone')
      expect((await errorOf(csv.read(failing()))).message).to.equal('gone')
      expect((await errorOf(csv.writeFile('./missing/x.csv'))).code).to.equal(
        'ENOENT',
      )
      // Windows can't open a folder, other systems can't read it
      expect((await errorOf(csv.readFile('./spec'))).code).to.match(
        /^(EISDIR|EPERM|EACCES)$/,
      )
    })
  })

  describe('streaming writer', () => {
    it('checks the names of sheets', () => {
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: new StreamBuf(),
      })
      expect(workbook.getWorksheet()).to.be.undefined()
      const worksheet = workbook.addWorksheet('Sheet2')
      expect(workbook.getWorksheet()).to.equal(worksheet)
      expect(() => workbook.addWorksheet('sheet2')).to.throw('already exists')
      expect(() => workbook.addWorksheet('a/b')).to.throw('cannot include')
      expect(workbook.addWorksheet().name).to.equal('sheet3')
    })

    it('finds cells', () => {
      const worksheet = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: new StreamBuf(),
      }).addWorksheet('S')
      worksheet.getCell('B2').value = 5
      expect(worksheet.findCell('B2').value).to.equal(5)
      expect(worksheet.findCell(2, 2).value).to.equal(5)
      expect(worksheet.findCell('C2')).to.be.undefined()
    })

    it('writes no merge of one cell', async () => {
      const buffer = await stream((workbook) => {
        const worksheet = workbook.addWorksheet('S')
        worksheet.mergeCells('A1')
        worksheet.mergeCells('B2:C3')
      })
      expect(read(buffer, SHEET)).to.contain(
        '<mergeCells count="1"><mergeCell ref="B2:C3"/></mergeCells>',
      )
    })
  })
})
