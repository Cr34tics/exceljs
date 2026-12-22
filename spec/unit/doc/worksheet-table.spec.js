const colCache = verquire('utils/col-cache')
const Excel = verquire('exceljs')

const spliceArray = (a, index, count, ...rest) => {
  const clone = [...a]
  clone.splice(index, count, ...rest)
  return clone
}

const values = [
  ['Date', 'Id', 'Word'],
  [new Date('2019-08-01'), 1, 'Bird'],
  [new Date('2019-08-02'), 2, 'is'],
  [new Date('2019-08-03'), 3, 'the'],
  [new Date('2019-08-04'), 4, 'Word'],
  ['Totals', { formula: 'SUBTOTAL(104,TestTable[Id])', result: 4 }, null],
]

function addTable(ref, ws) {
  return ws.addTable({
    name: 'TestTable',
    ref,
    headerRow: true,
    totalsRow: true,
    style: {
      theme: 'TableStyleDark3',
      showRowStripes: true,
    },
    columns: [
      { name: 'Date', totalsRowLabel: 'Totals', filterButton: true },
      {
        name: 'Id',
        totalsRowFunction: 'max',
        filterButton: true,
        totalsRowResult: 4,
      },
      {
        name: 'Word',
        filterButton: false,
        style: { font: { bold: true, name: 'Comic Sans MS' } },
      },
    ],
    rows: [
      [new Date('2019-08-01'), 1, 'Bird'],
      [new Date('2019-08-02'), 2, 'is'],
      [new Date('2019-08-03'), 3, 'the'],
      [new Date('2019-08-04'), 4, 'Word'],
    ],
  })
}

function checkTable(ref, ws, testValues) {
  const a = colCache.decodeAddress(ref)

  for (let i = -1; i <= testValues.length + 1; i++) {
    const vRow = testValues[i]
    const nRow = i + a.row
    const row = nRow >= 1 && ws.getRow(nRow)
    if (!row) continue
    for (let j = -1; j <= testValues[0].length + 1; j++) {
      const value = (vRow && vRow[j]) || null
      const nCol = j + a.col
      const cellValue = nCol >= 1 && row.getCell(nCol).value
      if (!cellValue) continue

      if (value instanceof Date) {
        expect(cellValue).to.equalDate(value)
      } else if (value === null) {
        expect(cellValue).to.be.null()
      } else if (typeof value === 'object') {
        expect(cellValue).to.deep.equal(value)
      } else {
        expect(cellValue).to.equal(value)
      }
    }
  }
}

describe('Worksheet', () => {
  describe('Table', () => {
    it('creates a table', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      addTable('A1', ws)

      checkTable('A1', ws, values)
    })

    it('removes header', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.headerRow = false
      table.commit()

      const newValues = spliceArray(values, 0, 1)
      checkTable('A1', ws, newValues)
    })

    it('removes totals', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.totalsRow = false
      table.commit()

      const newValues = spliceArray(values, 5, 1)
      checkTable('A1', ws, newValues)
    })

    it('moves the table', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.ref = 'C2'
      table.commit()

      checkTable('C2', ws, values)
    })

    it('removes a row', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.removeRows(1)
      table.commit()

      const newValues = spliceArray(values, 2, 1)
      checkTable('A1', ws, newValues)
    })

    it('adds a row', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.addRow([new Date('2019-08-05'), 5, 'Bird'])
      table.commit()

      const newValues = spliceArray(values, 5, 0, [
        new Date('2019-08-05'),
        5,
        'Bird',
      ])
      checkTable('A1', ws, newValues)
    })

    it('removes a column', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.removeColumns(1)
      table.commit()

      const newValues = values.map((rVals) => spliceArray(rVals, 1, 1))
      checkTable('A1', ws, newValues)
    })

    it('adds a column', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      table.addColumn(
        {
          name: 'Letter',
          totalsRowFunction: 'custom',
          totalsRowFormula: 'ROW()',
          totalsRowResult: 6,
          filterButton: true,
        },
        ['a', 'b', 'c', 'd'],
        2,
      )
      table.commit()

      const colValues = [
        'Letter',
        'a',
        'b',
        'c',
        'd',
        { formula: 'ROW()', result: 6 },
      ]
      const newValues = values.map((rVals, i) =>
        spliceArray(rVals, 2, 0, colValues[i]),
      )
      checkTable('A1', ws, newValues)
    })

    it('renames a column', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')
      const table = addTable('A1', ws)

      const column = table.getColumn(1)
      column.name = 'Code'
      table.commit()

      const newValues = [...values]
      newValues.splice(0, 1, ['Date', 'Code', 'Word'])
      newValues.splice(5, 1, [
        'Totals',
        { formula: 'SUBTOTAL(104,TestTable[Code])', result: 4 },
        null,
      ])

      checkTable('A1', ws, newValues)
    })

    it('has its displayName in totals, also after a change', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const table = ws.addTable({
        name: 'T',
        displayName: 'Shown',
        ref: 'A1',
        totalsRow: true,
        columns: [{ name: 'Id' }, { name: 'a', totalsRowFunction: 'sum' }],
        rows: [['x', 1]],
      })
      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,Shown[a])')

      table.displayName = undefined
      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,T[a])')

      table.name = 'New'
      table.commit()
      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,New[a])')
      expect(ws.getTable('New')).to.equal(table)
      expect(ws.getTables().length).to.equal(1)

      table.addRow(['y', 2])
      table.name = 'Newer'
      table.commit()
      expect(ws.getCell('B4').formula).to.equal('SUBTOTAL(109,Newer[a])')
      expect(ws.getCell('B3').value).to.equal(2)
    })

    it('keeps the cells that the program changed when it gets a name', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const table = ws.addTable({
        name: 'T',
        ref: 'A1',
        totalsRow: true,
        columns: [
          { name: 'Id' },
          { name: 'a', totalsRowFunction: 'sum', totalsRowResult: 1 },
          { name: 'b', totalsRowFunction: 'sum' },
        ],
        rows: [['x', 1, 2]],
      })
      ws.getCell('B2').value = 99
      ws.getCell('C3').value = 'mine'
      table.name = 'New'
      table.commit()
      expect(ws.getRow(2).values).to.deep.equal([, 'x', 99, 2])
      expect(ws.getRow(3).values).to.deep.equal([
        ,
        'Total',
        { formula: 'SUBTOTAL(109,New[a])', result: 1 },
        'mine',
      ])

      // a copy of the sheet has the table too, but no rows below it
      const copy = ws.workbook.addWorksheet('copy')
      copy.model = { ...ws.model, name: 'copy' }
      const [other] = copy.getTables()
      other.name = 'Other'
      other.commit()
      expect(copy.getCell('B2').value).to.equal(99)
    })

    it('has a name that no other table of the sheet has', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const [a, b] = ['A', 'B'].map((name) =>
        ws.addTable({ name, ref: 'A1', columns: [{ name: 'x' }], rows: [] }),
      )
      expect(() => {
        b.name = 'A'
      }).to.throw('Table name already exists: A')
      b.name = 'B'
      expect(ws.getTable('A')).to.equal(a)
      expect(ws.getTable('B')).to.equal(b)

      const other = ws.workbook.addWorksheet('other').addTable({
        name: 'O',
        displayName: 'P',
        ref: 'A1',
        columns: [{ name: 'x' }],
        rows: [],
      })
      ;['a', 'o', 'P'].forEach((name) => {
        expect(() => {
          b.name = name
        }).to.throw('Table name already exists')
        expect(() => {
          b.displayName = name
        }).to.throw('Table name already exists')
      })
      other.name = 'p'
      expect(ws.workbook.getWorksheet('other').getTable('p')).to.equal(other)

      ws.removeTable('A')
      a.name = 'C'
      expect(ws.getTable('C')).to.be.undefined()
    })

    it('leaves other cells alone when it changes again', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const table = ws.addTable({
        name: 'T',
        ref: 'A1',
        columns: [{ name: 'x' }, { name: 'y' }],
        rows: [[1, 2]],
      })
      table.ref = 'C1'
      table.commit()
      table.ref = 'E1'
      table.commit()
      expect(ws.getRow(1).values).to.deep.equal([, , , , , 'x', 'y'])

      table.removeColumns(1)
      table.commit()
      ws.getCell('F1').value = 'mine'
      table.addRow([3])
      table.commit()
      expect(ws.getCell('F1').value).to.equal('mine')
      expect(ws.getCell('E3').value).to.equal(3)
    })

    it('leaves nothing of its old rows and header behind', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const columns = [{ name: 'x' }, { name: 'y' }]
      const table = ws.addTable({
        name: 'T',
        ref: 'A1',
        columns,
        rows: [[1, 2], [3], [4, 5]],
      })
      const cells = () =>
        [1, 2, 3, 4].map((row) =>
          [1, 2].map((col) => ws.getCell(row, col).value),
        )
      table.removeRows(0)
      table.commit()
      expect(cells()).to.deep.equal([
        ['x', 'y'],
        [3, null],
        [4, 5],
        [null, null],
      ])

      const empty = ws.addTable({
        name: 'T',
        ref: 'A1',
        totalsRow: true,
        columns,
        rows: [],
      })
      ws.getCell('A2').value = null
      ws.getCell('A3').value = 'Total'
      ;[false, true].forEach((headerRow) => {
        empty.headerRow = headerRow
        empty.commit()
        expect(ws.getColumn(1).values).to.deep.equal(
          headerRow ? [, 'x', , 'Total'] : [, , 'Total'],
        )
      })
      const other = ws.workbook.addWorksheet('other')
      empty.load(other)
      expect(other.getColumn(1).values).to.deep.equal([, 'x', , 'Total'])
    })

    it('has a new name when it is added, and columns with different names', () => {
      const wb = new Excel.Workbook()
      const add = (sheet, name, columns = ['x']) =>
        (wb.getWorksheet(sheet) || wb.addWorksheet(sheet)).addTable({
          name,
          ref: 'A1',
          columns: columns.map((column) => ({ name: column })),
          rows: [],
        })
      add('a', 'T')
      expect(() => add('b', 'T')).to.throw('Table name already exists: T')
      expect(() => add('a', 't')).to.throw('Table name already exists: t')
      expect(wb.getWorksheet('b').getTables()).to.deep.equal([])
      expect(wb.getWorksheet('b').actualRowCount).to.equal(0)
      // it takes the place of the one on its own sheet
      expect(add('a', 'T')).to.equal(wb.getWorksheet('a').getTable('T'))

      expect(() => add('b', 'U', ['x', 'X'])).to.throw(
        'Table U has two columns with the name X',
      )
    })

    it('has one empty row if it has no rows', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const add = (options) =>
        ws.addTable({ columns: [{ name: 'x' }], rows: [], ...options })
      const table = add({ name: 'T', ref: 'A1', totalsRow: true })
      expect(table.model.tableRef).to.equal('A1:A3')
      expect(table.model.autoFilterRef).to.equal('A1:A2')
      expect(ws.getCell('A3').value).to.equal('Total')
      const { model } = add({ name: 'U', ref: 'C1', headerRow: false })
      expect(model.tableRef).to.equal('C1:C1')

      table.addRow([1])
      table.addRow([2])
      table.commit()
      expect(ws.getColumn(1).values).to.deep.equal([, 'x', 1, 2, 'Total'])
      table.removeRows(0, 2)
      table.commit()
      expect(ws.getColumn(1).values).to.deep.equal([, 'x', , 'Total'])
    })

    it('says that a row has more values than the table has columns', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const add = (row) =>
        ws.addTable({
          name: 'T',
          ref: 'A1',
          columns: [{ name: 'x' }],
          rows: [row],
        })
      expect(() => add([1, 2])).to.throw(
        'Table T has a row with more values than columns',
      )
      add([1])
    })

    it('has a label or a function in the first total', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      const table = ws.addTable({
        name: 'T',
        ref: 'A1',
        totalsRow: true,
        columns: [{ name: 'x' }],
        rows: [[1]],
      })
      expect(ws.getCell('A3').value).to.equal('Total')
      table.getColumn(0).totalsRowFunction = 'sum'
      table.commit()
      expect(ws.getCell('A3').formula).to.equal('SUBTOTAL(109,T[x])')
    })

    it('reads and changes the theme', () => {
      const table = new Excel.Workbook().addWorksheet('blort').addTable({
        name: 'T',
        ref: 'A1',
        style: { theme: 'TableStyleDark3' },
        columns: [{ name: 'a' }],
        rows: [],
      })
      expect(table.theme).to.equal('TableStyleDark3')
      table.theme = 'TableStyleLight1'
      expect(table.model.style.theme).to.equal('TableStyleLight1')
    })

    // GHSA-qjfh-3mh9-356v
    describe('escapes the name of a column in the formula of its total', () => {
      const functions = {
        average: 101,
        countNums: 102,
        count: 103,
        max: 104,
        min: 105,
        stdDev: 107,
        var: 110,
        sum: 109,
      }
      Object.entries(functions).forEach(([totalsRowFunction, number]) => {
        it(totalsRowFunction, () => {
          const ws = new Excel.Workbook().addWorksheet('blort')
          ws.addTable({
            name: 'T',
            ref: 'A1',
            totalsRow: true,
            columns: [
              { name: 'Id' },
              { name: "It's [x] #1 @2", totalsRowFunction },
              { name: 2024, totalsRowFunction },
            ],
            rows: [['a', 1, 2]],
          })
          expect(ws.getCell('B1').value).to.equal("It's [x] #1 @2")
          expect(ws.getCell('B3').formula).to.equal(
            `SUBTOTAL(${number},T[It''s '[x'] '#1 '@2])`,
          )
          expect(ws.getCell('C3').formula).to.equal(
            `SUBTOTAL(${number},T[2024])`,
          )
        })
      })
    })
  })
})
