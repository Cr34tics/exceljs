// *Note*: `fs.promises` not supported before Node.js 11.14.0;
// ExcelJS version range '>=8.3.0' (as of 2023-10-08).
const fs = require('fs')
const { promisify } = require('util')

const fsReadFileAsync = promisify(fs.readFile)

const { unzipSync } = require('fflate')

const ExcelJS = verquire('exceljs')
const parseSax = verquire('utils/parse-sax')

const PIVOT_TABLE_FILEPATHS = [
  'xl/pivotCache/pivotCacheRecords1.xml',
  'xl/pivotCache/pivotCacheDefinition1.xml',
  'xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels',
  'xl/pivotTables/pivotTable1.xml',
  'xl/pivotTables/_rels/pivotTable1.xml.rels',
]

const TEST_XLSX_FILEPATH = './spec/out/wb.test.xlsx'

const TEST_DATA = [
  ['A', 'B', 'C', 'D', 'E'],
  ['a1', 'b1', 'c1', 4, 5],
  ['a1', 'b2', 'c1', 4, 5],
  ['a2', 'b1', 'c2', 14, 24],
  ['a2', 'b2', 'c2', 24, 35],
  ['a3', 'b1', 'c3', 34, 45],
  ['a3', 'b2', 'c3', 44, 45],
]

// =============================================================================
// Tests

describe('Workbook', () => {
  describe('Pivot Tables', () => {
    it('if pivot table added, then certain xml and rels files are added', async () => {
      const workbook = new ExcelJS.Workbook()

      const worksheet1 = workbook.addWorksheet('Sheet1')
      worksheet1.addRows(TEST_DATA)

      const worksheet2 = workbook.addWorksheet('Sheet2')
      worksheet2.addPivotTable({
        sourceSheet: worksheet1,
        rows: ['A', 'B'],
        columns: ['C'],
        values: ['E'],
        metric: 'sum',
      })

      return workbook.xlsx.writeFile(TEST_XLSX_FILEPATH).then(async () => {
        const buffer = await fsReadFileAsync(TEST_XLSX_FILEPATH)
        const files = unzipSync(buffer)
        for (const filepath of PIVOT_TABLE_FILEPATHS) {
          expect(files[filepath]).to.not.be.undefined()
        }
      })
    })

    it('stores names and values with characters that XML reserves', async () => {
      const workbook = new ExcelJS.Workbook()
      const source = workbook.addWorksheet('Sheet1')
      source.addRows([
        ['A & B', 'C', '"D"'],
        ['x < 1', 'one\r\ntwo', 5],
        ['_x0041_', 'c', '<6>'],
      ])
      workbook.addWorksheet('Sheet2').addPivotTable({
        sourceSheet: source,
        rows: ['A & B'],
        columns: ['C'],
        values: ['"D"'],
        metric: 'sum',
      })
      const files = unzipSync(new Uint8Array(await workbook.xlsx.writeBuffer()))

      const read = async (filepath, element, attribute) => {
        const values = []
        for await (const events of parseSax([Buffer.from(files[filepath])])) {
          events.forEach(({ eventType, value }) => {
            if (eventType === 'opentag' && value.name === element) {
              values.push(value.attributes[attribute])
            }
          })
        }
        return values
      }
      const [records, definition, , table] = PIVOT_TABLE_FILEPATHS
      expect(await read(definition, 'cacheField', 'name')).to.deep.equal([
        'A & B',
        'C',
        '"D"',
      ])
      expect(await read(definition, 's', 'v')).to.deep.equal([
        '_x005F_x0041_',
        'x < 1',
        'c',
        'one_x000D_\ntwo',
      ])
      expect(await read(records, 's', 'v')).to.deep.equal(['<6>'])
      expect(await read(table, 'dataField', 'name')).to.deep.equal([
        'Sum of "D"',
      ])
    })

    it('if pivot table NOT added, then certain xml and rels files are not added', () => {
      const workbook = new ExcelJS.Workbook()

      const worksheet1 = workbook.addWorksheet('Sheet1')
      worksheet1.addRows(TEST_DATA)

      workbook.addWorksheet('Sheet2')

      return workbook.xlsx.writeFile(TEST_XLSX_FILEPATH).then(async () => {
        const buffer = await fsReadFileAsync(TEST_XLSX_FILEPATH)
        const files = unzipSync(buffer)
        for (const filepath of PIVOT_TABLE_FILEPATHS) {
          expect(files[filepath]).to.be.undefined()
        }
      })
    })
  })
})
