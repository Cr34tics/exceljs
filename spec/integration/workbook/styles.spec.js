const stream = require('stream')
const testUtils = require('../../utils/index')

const ExcelJS = verquire('exceljs')

const TEST_XLSX_FILE_NAME = './spec/out/wb.test.xlsx'

// =============================================================================
// Sample Data
const richTextSample = require('../data/rich-text-sample')
const richTextSampleA1 = require('../data/rich-text-sample-a1.json')

// =============================================================================
// Tests

describe('Workbook', () => {
  describe('Styles', () => {
    it('row styles and columns properly', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('blort')

      ws.columns = [
        { header: 'A1', width: 10 },
        {
          header: 'B1',
          width: 20,
          style: {
            font: testUtils.styles.fonts.comicSansUdB16,
            alignment: testUtils.styles.alignments[1].alignment,
          },
        },
        { header: 'C1', width: 30 },
      ]

      ws.getRow(2).font = testUtils.styles.fonts.broadwayRedOutline20

      ws.getCell('A2').value = 'A2'
      ws.getCell('B2').value = 'B2'
      ws.getCell('C2').value = 'C2'
      ws.getCell('A3').value = 'A3'
      ws.getCell('B3').value = 'B3'
      ws.getCell('C3').value = 'C3'

      return wb.xlsx
        .writeFile(TEST_XLSX_FILE_NAME)
        .then(() => {
          const wb2 = new ExcelJS.Workbook()
          return wb2.xlsx.readFile(TEST_XLSX_FILE_NAME)
        })
        .then((wb2) => {
          const ws2 = wb2.getWorksheet('blort')
          ;['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3'].forEach(
            (address) => {
              expect(ws2.getCell(address).value).to.equal(address)
            },
          )
          expect(ws2.getCell('B1').font).to.deep.equal(
            testUtils.styles.fonts.comicSansUdB16,
          )
          expect(ws2.getCell('B1').alignment).to.deep.equal(
            testUtils.styles.alignments[1].alignment,
          )
          expect(ws2.getCell('A2').font).to.deep.equal(
            testUtils.styles.fonts.broadwayRedOutline20,
          )
          expect(ws2.getCell('B2').font).to.deep.equal(
            testUtils.styles.fonts.broadwayRedOutline20,
          )
          expect(ws2.getCell('C2').font).to.deep.equal(
            testUtils.styles.fonts.broadwayRedOutline20,
          )
          expect(ws2.getCell('B3').font).to.deep.equal(
            testUtils.styles.fonts.comicSansUdB16,
          )
          expect(ws2.getCell('B3').alignment).to.deep.equal(
            testUtils.styles.alignments[1].alignment,
          )

          expect(ws2.getColumn(2).font).to.deep.equal(
            testUtils.styles.fonts.comicSansUdB16,
          )
          expect(ws2.getColumn(2).alignment).to.deep.equal(
            testUtils.styles.alignments[1].alignment,
          )

          expect(ws2.getRow(2).font).to.deep.equal(
            testUtils.styles.fonts.broadwayRedOutline20,
          )
        })
    })

    it('in-cell formats properly in xlsx file', () => {
      // Stream from input string
      const testData = Buffer.from(richTextSample, 'base64')

      // Initiate the source
      const bufferStream = new stream.PassThrough()

      // Write your buffer
      bufferStream.write(testData)
      bufferStream.end()

      const wb = new ExcelJS.Workbook()
      return wb.xlsx.read(bufferStream).then(() => {
        const ws = wb.worksheets[0]
        expect(ws.getCell('A1').value).to.deep.equal(richTextSampleA1)
        expect(ws.getCell('A1').text).to.equal(ws.getCell('A2').value)
      })
    })

    it('null cells retain style', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('blort')

      // one value here
      ws.getCell('B2').value = 'hello'

      // style here
      ws.getCell('B4').fill = testUtils.styles.fills.redDarkVertical
      ws.getCell('B4').font = testUtils.styles.fonts.broadwayRedOutline20

      return wb.xlsx
        .writeFile(TEST_XLSX_FILE_NAME)
        .then(() => {
          const wb2 = new ExcelJS.Workbook()
          return wb2.xlsx.readFile(TEST_XLSX_FILE_NAME)
        })
        .then((wb2) => {
          const ws2 = wb2.getWorksheet('blort')

          expect(ws2.getCell('B4').fill).to.deep.equal(
            testUtils.styles.fills.redDarkVertical,
          )
          expect(ws2.getCell('B4').font).to.deep.equal(
            testUtils.styles.fonts.broadwayRedOutline20,
          )
        })
    })

    it('sets row styles', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('basket')

      ws.getCell('A1').value = 5
      ws.getCell('A1').numFmt = testUtils.styles.numFmts.numFmt1
      ws.getCell('A1').font = testUtils.styles.fonts.arialBlackUI14

      ws.getCell('C1').value = 'Hello, World!'
      ws.getCell('C1').alignment = testUtils.styles.namedAlignments.bottomRight
      ws.getCell('C1').border = testUtils.styles.borders.doubleRed
      ws.getCell('C1').fill = testUtils.styles.fills.redDarkVertical

      ws.getRow(1).numFmt = testUtils.styles.numFmts.numFmt2
      ws.getRow(1).font = testUtils.styles.fonts.comicSansUdB16
      ws.getRow(1).alignment = testUtils.styles.namedAlignments.middleCentre
      ws.getRow(1).border = testUtils.styles.borders.thin
      ws.getRow(1).fill = testUtils.styles.fills.redGreenDarkTrellis

      expect(ws.getCell('A1').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('A1').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('A1').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('A1').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('A1').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )

      expect(ws.findCell('B1')).to.be.undefined()

      expect(ws.getCell('C1').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('C1').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('C1').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('C1').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('C1').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )

      // when we 'get' the previously null cell, it should inherit the row styles
      expect(ws.getCell('B1').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('B1').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('B1').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('B1').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('B1').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )
    })

    describe('Conditional formats and table columns', () => {
      const RED = {
        type: 'pattern',
        pattern: 'solid',
        bgColor: { argb: 'FFFF0000' },
      }
      const GREEN = { ...RED, bgColor: { argb: 'FF00FF00' } }

      const createWorkbook = () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('blort')
        ws.addTable({
          name: 'table1',
          ref: 'A1',
          columns: [
            { name: 'a', style: { fill: GREEN } },
            { name: 'b', style: { fill: RED } },
          ],
          rows: [[1, 2]],
        })
        ws.addConditionalFormatting({
          ref: 'A2:B2',
          rules: [RED, GREEN].map((fill) => ({
            type: 'expression',
            formulae: ['TRUE'],
            style: { fill },
          })),
        })
        return wb
      }

      const getRules = (wb) =>
        wb.getWorksheet('blort').conditionalFormattings[0].rules

      const getTable = (wb) => wb.getWorksheet('blort').getTable('table1')

      const saveAndGetFills = async (wb, options) => {
        const wb2 = new ExcelJS.Workbook()
        await wb2.xlsx.load(await wb.xlsx.writeBuffer(options))
        const getFill = ({ style }) => style && style.fill
        return {
          rules: getRules(wb2).map(getFill),
          columns: getTable(wb2).model.columns.map(getFill),
          cell: wb2.getWorksheet('blort').getCell('A2').fill,
        }
      }

      it('keep their styles without useStyles, unlike cells', async () => {
        expect(
          await saveAndGetFills(createWorkbook(), { useStyles: false }),
        ).to.deep.equal({
          rules: [RED, GREEN],
          columns: [GREEN, RED],
          cell: undefined,
        })
      })

      // null as well, because the XML writer skips only undefined
      ;[undefined, null].forEach((removed) => {
        it(`lose the style of a rule that is changed to ${removed}`, async () => {
          const wb = createWorkbook()
          await wb.xlsx.writeBuffer()

          getRules(wb)[0].style = removed
          const { rules } = await saveAndGetFills(wb)
          expect(rules).to.deep.equal([undefined, GREEN])
        })

        it(`lose the style of a column that is changed to ${removed}`, async () => {
          const wb = createWorkbook()
          await wb.xlsx.writeBuffer()

          getTable(wb).getColumn(0).style = removed
          const { columns } = await saveAndGetFills(wb)
          expect(columns).to.deep.equal([undefined, RED])
        })
      })

      it('keep their styles in workbooks that share them and are saved at once', async () => {
        const wb1 = createWorkbook()
        const wb2 = createWorkbook()
        getRules(wb2).splice(0, 2, getRules(wb1)[1])
        getTable(wb2).model.columns.reverse()
        getTable(wb2).model.columns[0] = getTable(wb1).model.columns[1]

        const [fills1, fills2] = await Promise.all(
          [wb1, wb2].map((wb) => saveAndGetFills(wb)),
        )
        expect(fills1.rules).to.deep.equal([RED, GREEN])
        expect(fills1.columns).to.deep.equal([GREEN, RED])
        expect(fills2.rules).to.deep.equal([GREEN])
        expect(fills2.columns).to.deep.equal([RED, GREEN])
      })

      it('keep number formats of a style that is used by two saves at once', async () => {
        const shared = Object.freeze({ numFmt: '0.000' })
        const workbooks = [[{ numFmt: '0.0' }, shared], [shared]].map(
          (styles) => {
            const wb = createWorkbook()
            const rules = styles.map((style) => ({
              type: 'expression',
              formulae: ['TRUE'],
              style,
            }))
            getRules(wb).splice(0, 2, ...rules)
            return wb
          },
        )

        const buffers = await Promise.all(
          workbooks.map((wb) => wb.xlsx.writeBuffer()),
        )
        const wb = new ExcelJS.Workbook()
        await wb.xlsx.load(buffers[0])
        expect(getRules(wb).map(({ style }) => style.numFmt)).to.deep.equal([
          { id: 164, formatCode: '0.0' },
          { id: 165, formatCode: '0.000' },
        ])
      })

      it('keep the name and style of a column from getColumn()', async () => {
        const wb = createWorkbook()
        wb.getWorksheet('blort').addTable({
          name: 'table2',
          ref: 'D1',
          columns: [getTable(wb).getColumn(1)],
          rows: [[3]],
        })

        const wb2 = new ExcelJS.Workbook()
        await wb2.xlsx.load(await wb.xlsx.writeBuffer())
        const { model } = wb2.getWorksheet('blort').getTable('table2')
        expect(model.columns[0].name).to.equal('b')
        expect(model.columns[0].style.fill).to.deep.equal(RED)
      })

      it('can have a cell as their style', async () => {
        const wb = createWorkbook()
        const redCell = wb.getWorksheet('blort').getCell('B2')
        getRules(wb)[1].style = redCell
        getTable(wb).getColumn(0).style = redCell

        const { rules, columns } = await saveAndGetFills(wb)
        expect(rules).to.deep.equal([RED, RED])
        expect(columns).to.deep.equal([RED, RED])
      })

      it('give a new rule a priority of its own', async () => {
        const wb = new ExcelJS.Workbook()
        await wb.xlsx.load(await createWorkbook().xlsx.writeBuffer())
        wb.getWorksheet('blort').addConditionalFormatting({
          ref: 'A2',
          rules: [{ type: 'expression', formulae: ['TRUE'] }],
        })

        const wb2 = new ExcelJS.Workbook()
        await wb2.xlsx.load(await wb.xlsx.writeBuffer())
        const priorities = wb2
          .getWorksheet('blort')
          .conditionalFormattings.flatMap(({ rules }) =>
            rules.map(({ priority }) => priority),
          )
        expect(priorities).to.deep.equal([1, 2, 3])
      })
    })

    it('sets col styles', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('basket')

      ws.getCell('A1').value = 5
      ws.getCell('A1').numFmt = testUtils.styles.numFmts.numFmt1
      ws.getCell('A1').font = testUtils.styles.fonts.arialBlackUI14

      ws.getCell('A3').value = 'Hello, World!'
      ws.getCell('A3').alignment = testUtils.styles.namedAlignments.bottomRight
      ws.getCell('A3').border = testUtils.styles.borders.doubleRed
      ws.getCell('A3').fill = testUtils.styles.fills.redDarkVertical

      ws.getColumn('A').numFmt = testUtils.styles.numFmts.numFmt2
      ws.getColumn('A').font = testUtils.styles.fonts.comicSansUdB16
      ws.getColumn('A').alignment =
        testUtils.styles.namedAlignments.middleCentre
      ws.getColumn('A').border = testUtils.styles.borders.thin
      ws.getColumn('A').fill = testUtils.styles.fills.redGreenDarkTrellis

      expect(ws.getCell('A1').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('A1').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('A1').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('A1').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('A1').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )

      expect(ws.findRow(2)).to.be.undefined()

      expect(ws.getCell('A3').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('A3').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('A3').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('A3').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('A3').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )

      // when we 'get' the previously null cell, it should inherit the column styles
      expect(ws.getCell('A2').numFmt).to.equal(testUtils.styles.numFmts.numFmt2)
      expect(ws.getCell('A2').font).to.deep.equal(
        testUtils.styles.fonts.comicSansUdB16,
      )
      expect(ws.getCell('A2').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('A2').border).to.deep.equal(
        testUtils.styles.borders.thin,
      )
      expect(ws.getCell('A2').fill).to.deep.equal(
        testUtils.styles.fills.redGreenDarkTrellis,
      )
    })

    describe('number formats that were loaded', () => {
      const saveAndLoad = async (wb) => {
        const wb2 = new ExcelJS.Workbook()
        await wb2.xlsx.load(await wb.xlsx.writeBuffer())
        return wb2
      }

      const createTable = (columns) => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('blort').addTable({
          name: 'table1',
          ref: 'A1',
          columns,
          rows: [[1, 2]],
        })
        return wb
      }

      const getColumns = (wb) =>
        wb.getWorksheet('blort').getTable('table1').model.columns

      it('are saved again for conditional formats', async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('blort')
        const numFmts = [
          { id: 164, formatCode: '0.0' },
          { id: 165, formatCode: '0.000' },
          { id: 10, formatCode: '0.00%' },
          { id: 0, formatCode: 'General' },
        ]
        numFmts.forEach(({ formatCode }, i) => {
          ws.addConditionalFormatting({
            ref: `A${i + 1}`,
            rules: [
              {
                type: 'expression',
                formulae: ['TRUE'],
                style: { numFmt: formatCode },
              },
            ],
          })
        })

        const wb2 = await saveAndLoad(await saveAndLoad(wb))
        expect(
          wb2
            .getWorksheet('blort')
            .conditionalFormattings.map((cf) => cf.rules[0].style.numFmt),
        ).to.deep.equal(numFmts)
      })

      it('are saved again for table columns', async () => {
        const wb = createTable([
          { name: 'a', style: { numFmt: '0.0' } },
          { name: 'b', style: { numFmt: '0.000' } },
        ])

        const wb2 = await saveAndLoad(await saveAndLoad(wb))
        expect(getColumns(wb2).map(({ style }) => style.numFmt)).to.deep.equal([
          { id: 164, formatCode: '0.0' },
          { id: 165, formatCode: '0.000' },
        ])
      })

      it('can be used in another workbook, also for cells', async () => {
        const wb = createTable([
          { name: 'a', style: { numFmt: '0.0' } },
          { name: 'b', style: { numFmt: '0.000' } },
        ])
        const columns = getColumns(await saveAndLoad(wb))

        // in reverse order, so that the formats get other ids than before
        const wb2 = await saveAndLoad(createTable(columns.reverse()))
        expect(getColumns(wb2).map(({ style }) => style.numFmt)).to.deep.equal([
          { id: 164, formatCode: '0.000' },
          { id: 165, formatCode: '0.0' },
        ])

        // a new table gives the styles of its columns to its cells
        const ws2 = wb2.getWorksheet('blort')
        expect(ws2.getCell('A2').numFmt).to.equal('0.000')
        expect(ws2.getCell('B2').numFmt).to.equal('0.0')
      })

      it('are saved again if they are empty', async () => {
        const numFmt = { id: 164, formatCode: '' }
        const wb = createTable([
          { name: 'a', style: { numFmt } },
          { name: 'b' },
        ])

        const wb2 = await saveAndLoad(wb)
        expect(getColumns(wb2)[0].style.numFmt).to.deep.equal(numFmt)
        expect(wb2.getWorksheet('blort').getCell('A2').numFmt).to.be.undefined()
      })
    })

    it('of conditional formats stay apart if they share a style object', async () => {
      const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
        filename: TEST_XLSX_FILE_NAME,
        useStyles: true,
      })
      const addSheet = (style) => {
        const ws = wb.addWorksheet()
        ws.addConditionalFormatting({
          ref: 'A1',
          rules: [{ type: 'expression', formulae: ['TRUE'], style }],
        })
        ws.commit()
      }

      const style = Object.create({ numFmt: '0.0' })
      style.font = { size: 10 }
      addSheet(style)
      style.numFmt = '0.000'
      style.font.size = 11
      addSheet(style)
      await wb.commit()
      expect(Object.keys(style)).to.deep.equal(['font', 'numFmt'])

      const wb2 = new ExcelJS.Workbook()
      await wb2.xlsx.readFile(TEST_XLSX_FILE_NAME)
      const styles = wb2.worksheets.map(
        (ws) => ws.conditionalFormattings[0].rules[0].style,
      )
      expect(styles.map(({ font }) => font.size)).to.deep.equal([10, 11])
      expect(styles.map(({ numFmt }) => numFmt)).to.deep.equal([
        { id: 164, formatCode: '0.0' },
        { id: 165, formatCode: '0.000' },
      ])
    })
  })
})
