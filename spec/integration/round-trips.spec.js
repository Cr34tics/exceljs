const { PassThrough, Readable } = require('stream')

const { load, patch, read } = require('../utils/patch-xlsx')

const ExcelJS = verquire('exceljs')

const WORKBOOK = 'xl/workbook.xml'
const SHEET = 'xl/worksheets/sheet1.xml'
const TABLE = 'xl/tables/table1.xml'

const write = async (fill) => {
  const workbook = new ExcelJS.Workbook()
  fill(workbook)
  return workbook.xlsx.writeBuffer()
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
})
