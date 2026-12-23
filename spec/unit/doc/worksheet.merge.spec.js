const testUtils = require('../../utils/index')

const Excel = verquire('exceljs')
const Dimensions = verquire('doc/range')

describe('Worksheet', () => {
  describe('Merge Cells', () => {
    it('references the same top-left value', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')

      // initial values
      ws.getCell('A1').value = 'A1'
      ws.getCell('B1').value = 'B1'
      ws.getCell('A2').value = 'A2'
      ws.getCell('B2').value = 'B2'

      ws.mergeCells('A1:B2')

      expect(ws.getCell('A1').value).to.equal('A1')
      expect(ws.getCell('B1').value).to.equal('A1')
      expect(ws.getCell('A2').value).to.equal('A1')
      expect(ws.getCell('B2').value).to.equal('A1')

      expect(ws.getCell('A1').type).to.equal(Excel.ValueType.String)
      expect(ws.getCell('B1').type).to.equal(Excel.ValueType.Merge)
      expect(ws.getCell('A2').type).to.equal(Excel.ValueType.Merge)
      expect(ws.getCell('B2').type).to.equal(Excel.ValueType.Merge)
    })

    it('does not allow overlapping merges', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')

      ws.mergeCells('B2:C3')

      // intersect four corners
      expect(() => {
        ws.mergeCells('A1:B2')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('C1:D2')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('C3:D4')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('A3:B4')
      }).to.throw(Error)

      // enclosing
      expect(() => {
        ws.mergeCells('A1:D4')
      }).to.throw(Error)
    })

    it('merges and unmerges', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')

      const expectMaster = function (range, master) {
        const d = new Dimensions(range)
        for (let i = d.top; i <= d.bottom; i++) {
          for (let j = d.left; j <= d.right; j++) {
            const cell = ws.getCell(i, j)
            const masterCell = master ? ws.getCell(master) : cell
            expect(cell.master.address).to.equal(masterCell.address)
          }
        }
      }

      // merge some cells, then unmerge them
      ws.mergeCells('A1:B2')
      expectMaster('A1:B2', 'A1')
      ws.unMergeCells('A1:B2')
      expectMaster('A1:B2', null)

      // unmerge just one cell
      ws.mergeCells('A1:B2')
      expectMaster('A1:B2', 'A1')
      ws.unMergeCells('A1')
      expectMaster('A1:B2', null)

      ws.mergeCells('A1:B2')
      expectMaster('A1:B2', 'A1')
      ws.unMergeCells('B2')
      expectMaster('A1:B2', null)

      // build 4 merge-squares
      ws.mergeCells('A1:B2')
      ws.mergeCells('D1:E2')
      ws.mergeCells('A4:B5')
      ws.mergeCells('D4:E5')

      expectMaster('A1:B2', 'A1')
      expectMaster('D1:E2', 'D1')
      expectMaster('A4:B5', 'A4')
      expectMaster('D4:E5', 'D4')

      // unmerge the middle
      ws.unMergeCells('B2:D4')

      expectMaster('A1:B2', null)
      expectMaster('D1:E2', null)
      expectMaster('A4:B5', null)
      expectMaster('D4:E5', null)
    })

    it('does not allow overlapping merges', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')

      ws.mergeCells('B2:C3')

      // intersect four corners
      expect(() => {
        ws.mergeCells('A1:B2')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('C1:D2')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('C3:D4')
      }).to.throw(Error)
      expect(() => {
        ws.mergeCells('A3:B4')
      }).to.throw(Error)

      // enclosing
      expect(() => {
        ws.mergeCells('A1:D4')
      }).to.throw(Error)
    })

    it('merges styles', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('blort')

      // initial value
      const B2 = ws.getCell('B2')
      B2.value = 5
      B2.style.font = testUtils.styles.fonts.broadwayRedOutline20
      B2.style.border = testUtils.styles.borders.doubleRed
      B2.style.fill = testUtils.styles.fills.blueWhiteHGrad
      B2.style.alignment = testUtils.styles.namedAlignments.middleCentre
      B2.style.numFmt = testUtils.styles.numFmts.numFmt1

      // expecting styles to be copied (see worksheet spec)
      ws.mergeCells('B2:C3')

      expect(ws.getCell('B2').font).to.deep.equal(
        testUtils.styles.fonts.broadwayRedOutline20,
      )
      expect(ws.getCell('B2').border).to.deep.equal(
        testUtils.styles.borders.doubleRed,
      )
      expect(ws.getCell('B2').fill).to.deep.equal(
        testUtils.styles.fills.blueWhiteHGrad,
      )
      expect(ws.getCell('B2').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('B2').numFmt).to.deep.equal(
        testUtils.styles.numFmts.numFmt1,
      )

      expect(ws.getCell('B3').font).to.deep.equal(
        testUtils.styles.fonts.broadwayRedOutline20,
      )
      expect(ws.getCell('B3').border).to.deep.equal(
        testUtils.styles.borders.doubleRed,
      )
      expect(ws.getCell('B3').fill).to.deep.equal(
        testUtils.styles.fills.blueWhiteHGrad,
      )
      expect(ws.getCell('B3').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('B3').numFmt).to.deep.equal(
        testUtils.styles.numFmts.numFmt1,
      )

      expect(ws.getCell('C2').font).to.deep.equal(
        testUtils.styles.fonts.broadwayRedOutline20,
      )
      expect(ws.getCell('C2').border).to.deep.equal(
        testUtils.styles.borders.doubleRed,
      )
      expect(ws.getCell('C2').fill).to.deep.equal(
        testUtils.styles.fills.blueWhiteHGrad,
      )
      expect(ws.getCell('C2').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('C2').numFmt).to.deep.equal(
        testUtils.styles.numFmts.numFmt1,
      )

      expect(ws.getCell('C3').font).to.deep.equal(
        testUtils.styles.fonts.broadwayRedOutline20,
      )
      expect(ws.getCell('C3').border).to.deep.equal(
        testUtils.styles.borders.doubleRed,
      )
      expect(ws.getCell('C3').fill).to.deep.equal(
        testUtils.styles.fills.blueWhiteHGrad,
      )
      expect(ws.getCell('C3').alignment).to.deep.equal(
        testUtils.styles.namedAlignments.middleCentre,
      )
      expect(ws.getCell('C3').numFmt).to.deep.equal(
        testUtils.styles.numFmts.numFmt1,
      )

      // the others have them only while they are merged
      ws.unMergeCells('C3')
      expect(ws.getCell('B2').numFmt).to.deep.equal(
        testUtils.styles.numFmts.numFmt1,
      )
      expect(ws.getCell('C3').style).to.deep.equal({})
    })

    it('preserves merges after row inserts', () => {
      const wb = new Excel.Workbook()
      const ws = wb.addWorksheet('testMergeAfterInsert')

      ws.addRow([1, 2])
      ws.addRow([3, 4])
      ws.mergeCells('A1:B2')
      ws.insertRow(1, ['Inserted Row Text'])

      const r2 = ws.getRow(2)
      const r3 = ws.getRow(3)

      const cellVals = []
      for (const r of [r2, r3]) {
        for (const cell of r._cells) {
          cellVals.push(cell._value)
        }
      }

      let nNumberVals = 0
      let nMergeVals = 0
      for (const cellVal of cellVals) {
        const { name } = cellVal.constructor
        if (name === 'NumberValue') nNumberVals += 1
        if (name === 'MergeValue' && cellVal.model.master === 'A2') {
          nMergeVals += 1
        }
      }
      expect(nNumberVals).to.deep.equal(1)
      expect(nMergeVals).to.deep.equal(3)
    })

    it('unmerges where a merge was before its rows or columns moved', () => {
      const moves = [
        ['B9:D11', (ws) => ws.insertRow(4, ['new'])],
        ['B10:D12', (ws) => ws.spliceRows(8, 0, ['new'], ['new'])],
        ['B7:D9', (ws) => ws.spliceRows(4, 1)],
        ['C8:E10', (ws) => ws.spliceColumns(1, 0, ['new'])],
        [
          'B9:D11',
          (ws) => {
            // its first cell was at B8, where the last row of this one is now
            ws.mergeCells('B6:D7')
            ws.insertRow(1, ['new'])
            ws.unMergeCells('B6')
          },
        ],
      ]
      moves.forEach(([moved, move]) => {
        ;['B8:D10', 'A1:Z100'].forEach((area) => {
          const ws = new Excel.Workbook().addWorksheet('blort')
          ws.mergeCells('AB1:AC1')
          // (without a cell above the first one of the merge)
          ws.getRow(7).values = ['A7', , , , 'E7']
          ws.getCell('B8').value = 'B8'
          ws.mergeCells('B8:D10')

          move(ws)
          ws.unMergeCells(area)
          expect(ws.model.merges).to.deep.equal(['AB1:AC1'])
          ws.mergeCells(moved)
          expect(ws.model.merges).to.deep.equal(['AB1:AC1', moved])
        })
      })
    })

    it('unmerges in an area that goes on beside the worksheet', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      ws.mergeCells('A1:B2')
      ws.mergeCells('XFC1:XFD2')

      ws.unMergeCells(-1, -1, 3, 3)
      expect(ws.model.merges).to.deep.equal(['XFC1:XFD2'])
      ws.unMergeCells(1, 16380, 3, 16390)
      expect(ws.model.merges).to.deep.equal([])
    })

    it('keeps a merge when its rows get new values', () => {
      const ws = new Excel.Workbook().addWorksheet('blort')
      ws.mergeCells('A1:A3')
      const a1 = ws.getCell('A1')
      a1.note = 'note'
      a1.font = { bold: true }

      ws.getRow(1).values = ['new']
      expect(ws.getCell('A3').value).to.equal('new')
      expect(ws.getCell('A1').note).to.be.undefined()
      expect(ws.getCell('A1').font).to.be.undefined()

      const { model } = ws.getRow(1)
      model.cells[0].value = 'model'
      ws.getRow(1).model = model
      expect(ws.getCell('A3').value).to.equal('model')

      ws.getRow(2).values = ['own']
      ws.unMergeCells('A1')
      expect(ws.getCell('A1').isMerged).to.be.false()
    })
  })

  it('is not slow with many merges in a row or a cell far below them', function () {
    this.timeout(4000)
    const ws = new Excel.Workbook().addWorksheet('blort')
    for (let col = 1; col < 4000; col += 2) ws.mergeCells(1, col, 1, col + 1)
    ws.model.merges.forEach((merge) => ws.unMergeCells(merge))
    expect(ws.hasMerges).to.be.false()

    ws.getCell('XFD1048576').value = 1
    for (let col = 1; col <= 200; col++) {
      ws.mergeCellsWithoutStyle(1, col, 1048576, col)
    }
    expect(ws.model.merges).to.have.lengthOf(200)
  })

  it('is not slow with many merges in a model', () => {
    const ws = new Excel.Workbook().addWorksheet('blort')
    const mergeCells = []
    for (let row = 1; row <= 10000; row++) mergeCells.push(`A${row}:B${row}`)
    ws.model = { ...ws.model, mergeCells }
    expect(ws.model.merges).to.deep.equal(mergeCells)
  })

  // its cells are not created, but they act as if they were there
  describe('Merge of more than 100,000 cells', () => {
    let ws
    beforeEach(() => {
      ws = new Excel.Workbook().addWorksheet('blort')
      ws.getCell('B2').value = 'B2'
      ws.getCell('C3').value = 'C3'
      ws.getCell('D4').value = 'D4'
      ws.mergeCellsWithoutStyle('B2:C1048576')
    })

    it('has the cells that are there and those created later', () => {
      expect(ws.rowCount).to.equal(4)
      expect(ws.getCell('C3').value).to.equal('B2')
      expect(ws.getCell('C500').type).to.equal(Excel.ValueType.Merge)
      expect(ws.getCell('C500').master).to.equal(ws.getCell('B2'))
      expect(ws.getCell('D500').isMerged).to.be.false()

      ws.getCell('C501').value = 'new'
      expect(ws.getCell('B2').value).to.equal('new')

      // also without any other cell
      ws.mergeCellsWithoutStyle('F1:G1048576')
      expect(ws.getCell('F1').isMerged).to.be.true()
    })

    it('can have whole columns', () => {
      ws.getCell('F1').font = { bold: true }
      ws.getCell('G4').value = 4
      ws.mergeCells('F:G')

      expect(ws.rowCount).to.equal(4)
      expect(ws.model.merges).to.include('F1:G1048576')
      expect(ws.getCell('G4').font.bold).to.be.true()
      expect(ws.getCell('G5').master).to.equal(ws.getCell('F1'))
    })

    it('leaves the cells beside it alone', () => {
      ws.getCell('A9').value = 'A9'
      ws.getCell('XFD9').value = 'XFD9'
      ws.mergeCellsWithoutStyle('D9:XFC20')

      expect(ws.getCell('A9').value).to.equal('A9')
      expect(ws.getCell('XFD9').value).to.equal('XFD9')
      ws.unMergeCells('D9')
      expect(ws.getCell('C9').master).to.equal(ws.getCell('B2'))
    })

    it('leaves the cells above and below it alone', () => {
      const other = new Excel.Workbook().addWorksheet('other')
      const rows = [1, 2, 3, 4, 5, 60000, 60001]
      rows.forEach((row) => {
        other.getCell(row, 3).value = row
      })
      ;[1, 2, 3, 4, 5, 6, 60000, 60001, 60002].forEach((top) => {
        const bottom = top + 59999
        ws.model = { ...other.model, mergeCells: [`B${top}:C${bottom}`] }

        const merged = rows.filter((row) => ws.getCell(row, 3).isMerged)
        expect(merged).to.deep.equal(
          rows.filter((row) => row >= top && row <= bottom),
        )
      })
    })

    it('is not taken off with a merge above it', () => {
      ws.mergeCells('B1:C1')
      ws.getCell('C2')
      ws.unMergeCells('B1')
      expect(ws.getCell('C2').master).to.equal(ws.getCell('B2'))

      ws.mergeCells('B1:C1')
      ws.unMergeCells('B2')
      expect(ws.getCell('C1').master).to.equal(ws.getCell('B1'))
    })

    it('takes no time for many rows below it', function () {
      this.timeout(4000)
      const mergeCells = []
      for (let i = 1; i <= 1000; i++) {
        mergeCells.push(new Dimensions(1, i, 100001, i).range)
      }
      ws.getCell('E100001').value = 'E'
      for (let i = 1; i <= 40000; i++) ws.getCell(1000000 + i, 1).value = i
      ws.model = { ...ws.model, mergeCells }

      expect(ws.model.merges).to.deep.equal(mergeCells)
      expect(ws.getCell('E100001').type).to.equal(Excel.ValueType.Merge)
    })

    it('takes no time for many rows inside', function () {
      this.timeout(4000)
      const mergeCells = []
      for (let i = 1; i <= 1000; i++) {
        mergeCells.push(new Dimensions(1, i, 1048576, i).range)
      }
      const rows = Array.from(Array(400000).keys(), (i) => ({
        number: i + 1,
        cells: [],
      }))
      rows[399999].cells.push({ address: 'ALL400000', type: 2, value: 1 })
      ws.model = { ...ws.model, rows, mergeCells }

      expect(ws.model.merges).to.deep.equal(mergeCells)
      expect(ws.getCell('ALL400000').type).to.equal(Excel.ValueType.Merge)
    })

    it('knows where the small merges are that have moved before', () => {
      ws = new Excel.Workbook().addWorksheet('blort')
      ws.mergeCells('B2:C4')
      ws.insertRow(1, [])
      ws.mergeCells('H1:I1048576')
      expect(ws.model.merges).to.deep.equal(['B3:C5', 'H1:I1048576'])
      ws.insertRow(1, [])
      expect(ws.model.merges).to.deep.equal(['B4:C6', 'H2:I1048576'])
      ws.mergeCells('B2:C2')
    })

    it('unmerges from a cell that is not there', () => {
      ws.unMergeCells('C500')

      expect(ws.hasMerges).to.be.false()
      ;['B2', 'C3', 'C500'].forEach((address) => {
        expect(ws.getCell(address).isMerged).to.be.false()
      })
      ws.mergeCells('C500:D501')
      expect(ws.model.merges).to.deep.equal(['C500:D501'])
    })

    it('does not allow overlapping merges', () => {
      expect(() => {
        ws.mergeCells('C500:D501')
      }).to.throw('Cannot merge already merged cells')
    })

    it('moves with rows and columns', () => {
      const expectMerge = (range, d4) => {
        expect(ws.model.merges).to.deep.equal([range])
        const master = ws.getCell(range.split(':')[0])
        expect(master.value).to.equal('B2')
        expect(ws.getCell(d4).value).to.equal('D4')
        // the cell to the left of D4 is always in it
        const { row, col } = ws.getCell(d4)
        expect(ws.getCell(row, col - 1).master).to.equal(master)
        expect(ws.getCell(50, col - 1).master).to.equal(master)
      }

      expectMerge('B2:C1048576', 'D4')
      // it can't go on after the last row
      ws.insertRow(1, ['a', 'b', 'c'])
      expectMerge('B3:C1048576', 'D5')
      ws.spliceRows(1, 2)
      expectMerge('B1:C1048574', 'D3')
      // it grows and shrinks with the rows and columns in it
      ws.insertRow(2, ['a', 'b', 'c'])
      expectMerge('B1:C1048575', 'D4')
      ws.spliceRows(2, 1)
      expectMerge('B1:C1048574', 'D3')
      ws.spliceColumns(3, 0, ['a'], ['b'])
      expectMerge('B1:E1048574', 'F3')
      ws.spliceColumns(1, 1)
      expectMerge('A1:D1048574', 'E3')

      ws.spliceColumns(1, 4)
      expect(ws.hasMerges).to.be.false()
      expect(ws.getCell('A3').value).to.equal('D4')
    })

    it('keeps its value and those of a row in it that gets values', () => {
      ws.getRow(3).values = [1, 2, 3]
      ws.addRow([4, 5, 6])
      ws.insertRow(4, [7, 8, 9])
      ws.spliceRows(1, 1)

      expect(ws.model.merges).to.deep.equal(['B1:C1048575'])
      expect(ws.getCell('B1').value).to.equal('B2')
      expect(ws.getCell('B2').value).to.equal(2)
      expect(ws.getCell('C3').value).to.equal(9)
      expect(ws.getCell('C4').value).to.equal('B2')
      expect(ws.getCell('C5').value).to.equal(6)

      ws.getRow(1).values = [1, 2, 3]
      expect(ws.getCell('B1').value).to.equal(2)
      expect(ws.getCell('B1').isMerged).to.be.true()
    })

    it('keeps its value and style without its first row and column', () => {
      ws.getCell('B2').font = { bold: true }
      ws.spliceRows(2, 1)
      expect(ws.getCell('C500').value).to.equal('B2')
      expect(ws.getCell('B2').font.bold).to.be.true()
      ws.spliceColumns(2, 1)
      expect(ws.model.merges).to.deep.equal(['B2:B1048575'])
      expect(ws.getCell('B2').value).to.equal('B2')

      ws.spliceRows(2, 1048573)
      expect(ws.hasMerges).to.be.false()
      expect(ws.getCell('B2').value).to.equal('B2')
    })

    it('leaves what its new first cell has', () => {
      ws.getRow(3).values = [1, 'own', 3]
      ws.getCell('B3').font = { italic: true }
      ws.spliceRows(2, 1)

      expect(ws.model.merges).to.deep.equal(['B2:C1048575'])
      expect(ws.getCell('B2').value).to.equal('own')
      expect(ws.getCell('B2').font).to.deep.equal({ italic: true })

      ws.getCell('B2').value = null
      ws.getCell('B3').font = { size: 20 }
      ws.spliceRows(2, 1)
      expect(ws.getCell('B2').font).to.deep.equal({ size: 20 })
    })

    it('moves together with a small merge', () => {
      ws.mergeCells('F1:G1')
      ws.mergeCellsWithoutStyle('H1:I1048576')
      ws.spliceColumns(4, 2)

      expect(ws.model.merges).to.deep.equal([
        'B2:C1048576',
        'D1:E1',
        'F1:G1048576',
      ])
    })

    it('stays if a splice removes nothing or fails', () => {
      ws.spliceRows(5)
      ws.spliceColumns(3)
      expect(ws.model.merges).to.deep.equal(['B2:C1048576'])

      ws.getCell('A1').value = 'A1'
      ws.getCell('XFD2').value = 'last'
      expect(() => ws.spliceColumns(1, 0, ['x'])).to.throw('out of bounds')
      // no row has moved
      expect(ws.getCell('A1').value).to.equal('A1')
      expect(ws.model.merges).to.deep.equal(['B2:C1048576'])
      expect(ws.getCell('C3').value).to.equal('B2')
    })

    it('leaves the small merges in place if a splice fails', () => {
      ws.getCell('E5').value = 'E5'
      ws.mergeCells('E5:F6')
      expect(() => ws.insertRow(4, [1n])).to.throw('BigInt')
      expect(() => ws.spliceColumns(4, 0, [1n])).to.throw('BigInt')

      expect(ws.model.merges).to.have.members(['B2:C1048576', 'E5:F6'])
      expect(ws.getCell('F6').value).to.equal('E5')
      expect(ws.getCell('E7').value).to.equal(null)
      expect(ws.getCell('G5').value).to.equal(null)
    })

    it('keeps its value if it has whole columns', () => {
      ws.mergeCellsWithoutStyle('F1:G1048576')
      ws.getCell('F1').value = 'F1'
      ws.insertRow(1, ['new'])

      expect(ws.model.merges).to.include('F2:G1048576')
      expect(ws.getCell('G5').value).to.equal('F1')
    })

    it('has the new value in all of its cells', () => {
      ws.getRow(2).values = [undefined, 'new']

      expect(ws.getCell('C3').value).to.equal('new')
      expect(ws.getCell('C500').value).to.equal('new')
    })

    it('duplicates a row that is not there', () => {
      ws.duplicateRow(500, 2, true)

      expect(ws.model.merges).to.deep.equal(['B2:C1048576'])
      expect(ws.getCell('B502').value).to.equal('B2')
    })

    it('is gone when the worksheet gets another model', () => {
      ws.model = new Excel.Workbook().addWorksheet('other').model

      expect(ws.hasMerges).to.be.false()
      expect(ws.getCell('C3').isMerged).to.be.false()
    })
  })

  // the ranges of a workbook can have more than 1,000,000 cells together
  describe('Merge that stays a range after 1,000,000 cells', () => {
    let wb
    let ws
    beforeEach(() => {
      wb = new Excel.Workbook()
      ws = wb.addWorksheet('blort')
      ws.getCell('B2').value = 'B2'
      ws.getCell('D4').value = 'D4'
    })

    // as from a file, with so many cells left
    const merge = (left, ...mergeCells) => {
      const made = { cells: 1000000 - left }
      ws.model = { ...ws.model, mergeCells, made }
    }

    it('has the cells that are there and those created later', () => {
      ws.getCell('B2').font = { bold: true }
      merge(40, 'B2:C9')

      expect(ws.actualRowCount).to.equal(2)
      expect(ws.getCell('C9').type).to.equal(Excel.ValueType.Merge)
      expect(ws.getCell('C9').value).to.equal('B2')
      expect(ws.getCell('C9').font).to.be.undefined()
      expect(ws.getCell('D9').isMerged).to.be.false()

      ws.getCell('B8').value = 'new'
      expect(ws.getCell('B2').value).to.equal('new')
      expect(() => ws.mergeCells('C8:D8')).to.throw(
        'Cannot merge already merged cells',
      )
    })

    it('leaves the cells beside it alone', () => {
      merge(0, 'A1:B9', 'E1:F9')
      expect(ws.getCell('D4').value).to.equal('D4')
    })

    it('is merged with a first cell that is created again', () => {
      const moveFirstCell = () => {
        merge(0, 'D2:E9')
        ws.getRow(2).splice(1, 0, 'new')
        expect(ws.findCell('D2')).to.be.undefined()
      }

      moveFirstCell()
      expect(ws.getCell('D2').isMerged).to.be.true()

      ws = wb.addWorksheet('other')
      moveFirstCell()
      ws.unMergeCells('D2:E9')
      expect(ws.getCell('D2').isMerged).to.be.false()
      ws.mergeCells('D2:D3')
      expect(ws.getCell('D2').isMerged).to.be.true()
    })

    it('gets its cells if they are not too many', () => {
      // 16 cells, and as many again and more for 8 rows
      merge(41, 'B2:C9')

      expect(ws.actualRowCount).to.equal(8)
      expect(ws.model).to.not.have.property('bigMerges')
    })

    it('is no merge if it has only one cell', () => {
      merge(0, 'B2:B2')

      expect(ws.getCell('B2').isMerged).to.be.false()
      expect(ws.model).to.not.have.property('bigMerges')
    })

    it('gets no new row inside', () => {
      merge(0, 'B2:C9', 'E2:E5')

      expect(ws.addRow(['a']).number).to.equal(10)
      ws.spliceRows(9, 2)
      expect(ws.model.merges).to.have.members(['B2:C8', 'E2:E5'])
      expect(ws.addRow(['a']).number).to.equal(9)
    })

    it('has its last column', () => {
      merge(0, 'B2:F9')

      expect(ws.columnCount).to.equal(6)
      expect(ws.dimensions.range).to.equal('B2:F9')
      expect(ws.model.dimensions.range).to.equal('B2:F9')
      ws.spliceColumns(3, 0, [])
      expect(ws.columnCount).to.equal(7)
      ws.getCell(2, ws.columnCount + 1).value = 'new'
      expect(ws.getCell('B2').value).to.equal('B2')
    })

    it('takes no time to move if there are many wide ones', () => {
      const mergeCells = []
      for (let row = 5; row <= 1004; row++) mergeCells.push(`A${row}:XFD${row}`)
      merge(0, ...mergeCells)

      ws.insertRow(1, [])
      expect(ws.model.merges).to.have.lengthOf(1000)
      expect(ws.getCell('XFD1005').master).to.equal(ws.getCell('A1005'))
    })

    it('takes no time to use the cells beside many others or take them off', () => {
      ws = wb.addWorksheet('many')
      const mergeCells = []
      for (let row = 1; row <= 10000; row++) {
        ws.getCell(row, 1).value = row
        mergeCells.push(`A${row}:B${row}`)
      }
      merge(0, ...mergeCells)

      expect(ws.getColumn(2).values[10000]).to.equal(10000)
      expect(ws.getColumn(3).values).to.deep.equal([])
      for (let row = 1; row <= 5000; row++) {
        ws.unMergeCells(`B${row}`)
        ws.unMergeCells(`C${row}`)
      }
      expect(ws.model.merges).to.have.lengthOf(5000)
      ws.unMergeCells('A1:B10000')
      expect(ws.model.merges).to.deep.equal([])
      expect(ws.getCell('B10000').isMerged).to.be.false()
    })

    it('stays a range if its rows need too much', () => {
      // 50,000 cells, but each row has 1,022 empty places before its cell
      ws.model = { ...ws.model, mergeCells: ['AMI1:AMI50000'] }

      expect(ws.actualRowCount).to.equal(2)
      expect(ws.getCell('AMI50000').isMerged).to.be.true()
    })

    it('counts the merges of all worksheets', () => {
      wb.addWorksheet('two')
      wb.addWorksheet('three')
      const { model } = wb
      const worksheets = model.worksheets.map((worksheet) => ({
        ...worksheet,
        mergeCells: ['B2:C9'],
      }))
      wb.model = { ...model, worksheets, made: { cells: 1000000 - 100 } }

      const counts = wb.worksheets.map((sheet) => sheet.actualRowCount)
      expect(counts).to.deep.equal([8, 8, 0])
    })

    it('unmerges from a cell that is not there', () => {
      merge(0, 'B2:C9', 'E5:F6')
      ws.unMergeCells('C8')

      expect(ws.model.merges).to.deep.equal(['E5:F6'])
      expect(ws.getCell('B2').isMerged).to.be.false()
      expect(ws.getCell('C9').isMerged).to.be.false()
      expect(ws.getCell('F6').isMerged).to.be.true()
    })

    it('stays a range when rows and columns move', () => {
      merge(40, 'B2:C9')

      ws.insertRow(1, ['a'])
      expect(ws.model.merges).to.deep.equal(['B3:C10'])
      ws.insertRow(4, ['a'])
      expect(ws.model.merges).to.deep.equal(['B3:C11'])
      ws.spliceRows(4, 3)
      expect(ws.model.merges).to.deep.equal(['B3:C8'])
      ws.spliceColumns(1, 0, [], [])
      expect(ws.model.merges).to.deep.equal(['D3:E8'])
      ws.spliceColumns(5, 1)
      expect(ws.model.merges).to.deep.equal(['D3:D8'])

      expect(ws.actualRowCount).to.equal(2)
      expect(ws.getCell('D8').value).to.equal('B2')

      ws.unMergeCells('D7')
      expect(ws.getCell('D3').isMerged).to.be.false()
    })

    it('keeps its value without its first row or column', () => {
      ws.getCell('B2').note = 'note'
      merge(0, 'B2:C9')

      ws.spliceRows(2, 1)
      expect(ws.model.merges).to.deep.equal(['B2:C8'])
      expect(ws.getCell('C8').value).to.equal('B2')
      expect(ws.getCell('B2').note).to.equal('note')

      ws.getCell('C2').note = 'own'
      ws.spliceColumns(2, 1)
      expect(ws.model.merges).to.deep.equal(['B2:B8'])
      expect(ws.getCell('B8').value).to.equal('B2')
      expect(ws.getCell('B2').note).to.equal('own')

      ws.spliceRows(3, 6)
      expect(ws.model.merges).to.deep.equal([])
      expect(ws.getCell('B2').value).to.equal('B2')
    })

    it('gets the value of a cell that becomes its first one', () => {
      merge(0, 'B2:C9')

      ws.spliceColumns(3, 0, [null, 'new'])
      expect(ws.getCell('C2').value).to.equal('new')
      ws.spliceColumns(2, 1)
      expect(ws.model.merges).to.deep.equal(['B2:C9'])
      expect(ws.getCell('C9').value).to.equal('new')
    })

    it('moves together with those that have their cells', () => {
      ws.getCell('B5').value = 'B5'
      ws.getCell('D6').font = { bold: true }
      ws.getCell('E5').value = 'E5'
      merge(13, 'B5:D6', 'B2:C4', 'E5:F6', 'H1:I1')

      const expectMerges = (merges) => {
        expect(ws.model.merges).to.have.members(Object.keys(merges))
        Object.keys(merges).forEach((range) => {
          range.split(':').forEach((address) => {
            expect(ws.getCell(address).value).to.equal(merges[range])
          })
        })
      }

      ws.insertRow(2, ['a'])
      expectMerges({
        'B6:D7': 'B5',
        'B3:C5': 'B2',
        'E6:F7': 'E5',
        'H1:I1': null,
      })
      ws.spliceColumns(1, 1)
      expectMerges({
        'A6:C7': 'B5',
        'A3:B5': 'B2',
        'D6:E7': 'E5',
        'G1:H1': null,
      })
      ws.spliceRows(5, 2, ['a'])
      expectMerges({
        'A6:C6': 'B5',
        'A3:B4': 'B2',
        'D6:E6': 'E5',
        'G1:H1': null,
      })
      expect(ws.model.bigMerges).to.not.include('A6:C6')
      ws.spliceColumns(3, 0, [], [])
      expectMerges({
        'A6:E6': 'B5',
        'A3:B4': 'B2',
        'F6:G6': 'E5',
        'I1:J1': null,
      })
      expect(ws.getCell('E6').font).to.deep.equal({ bold: true })
      // new columns in a merge give it no cells
      expect(ws.model.bigMerges).to.include('A6:E6')
    })

    it('keeps new values in a small merge beside it', () => {
      merge(20, 'B4:D6', 'F1:G9')
      ws.spliceRows(5, 1, [, , , 'new'])

      expect(ws.model.merges).to.have.members(['B4:D6', 'F1:G9'])
      expect(ws.model.bigMerges).to.deep.equal(['F1:G9'])
      expect(ws.getCell('C5').value).to.equal('new')
      expect(ws.getCell('D5').master).to.equal(ws.getCell('B4'))
    })

    it('is not merged if two others overlap', () => {
      const expectError = (left, ...mergeCells) => {
        expect(() => merge(left, 'B2:C9', ...mergeCells)).to.throw(
          'Cannot merge already merged cells',
        )
        expect(ws.model.merges).to.deep.equal([])
        expect(ws.model).to.not.have.property('bigMerges')
      }

      expectError(1000, 'E1:F2', 'F2:G3')
      expectError(13, 'E1:F2', 'F2:G3')
      expectError(0, 'E1:F2', 'E2:G2')
      expectError(0, 'E4:E9', 'G2:G9', 'D7:H7')
      expectError(0, 'E4:E9', 'D2:F4')
      // side by side and below each other
      merge(0, 'B2:C9', 'E4:E9', 'D4:D5', 'D6:D9', 'F1:F9', 'C10:F10')
      expect(ws.model.merges).to.have.lengthOf(6)
      expect(ws.getCell('D4').master).to.equal(ws.getCell('D4'))
      expect(ws.getCell('D9').master).to.equal(ws.getCell('D6'))
      expect(ws.getCell('F10').master).to.equal(ws.getCell('C10'))
    })

    it('stays a range in a copy of the worksheet', () => {
      merge(40, 'B2:C9')

      const copy = wb.addWorksheet('copy')
      const { merges } = ws.model
      copy.model = { ...ws.model, name: 'copy', mergeCells: merges }

      expect(copy.actualRowCount).to.equal(2)
      expect(copy.getCell('C9').value).to.equal('B2')
    })
  })
})
