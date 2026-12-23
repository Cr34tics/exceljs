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

    it('takes the place of a small merge that does not move', () => {
      ws.mergeCells('F1:G1')
      ws.mergeCellsWithoutStyle('H1:I1048576')
      ws.spliceColumns(4, 2)

      expect(ws.model.merges).to.deep.equal(['B2:C1048576', 'F1:G1048576'])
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
})
