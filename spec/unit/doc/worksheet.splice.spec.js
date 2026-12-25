const Excel = verquire('exceljs')

describe('Worksheet', () => {
  describe('Splice', () => {
    let ws
    beforeEach(() => {
      ws = new Excel.Workbook().addWorksheet('blort')
      ws.addRows([[1], [2], [3], [4], [5]])
    })

    const columnA = () => ws.getColumn(1).values.slice(1)

    it('removes the last rows', () => {
      ws.spliceRows(4, 2)
      expect(columnA()).to.deep.equal([1, 2, 3])
      expect(ws.rowCount).to.equal(3)

      ws.addRows([[4], [5]])
      ws.spliceRows(2, 3, ['new'])
      expect(columnA()).to.deep.equal([1, 'new', 5])
      ws.spliceRows(2, 9)
      expect(columnA()).to.deep.equal([1])

      // and the empty ones before them
      ws.getCell('A5').value = 5
      ws.spliceRows(5, 1)
      expect(ws.lastRow.number).to.equal(1)
    })

    it('keeps the height of a row that gets new values', () => {
      ws.getRow(4).height = 30
      ws.spliceRows(4, 2, ['new'])

      expect(columnA()).to.deep.equal([1, 2, 3, 'new'])
      expect(ws.getRow(4).height).to.equal(30)
    })

    it('is not slow if the only cells are far to the right', () => {
      for (let i = 6; i <= 3000; i++) ws.getCell(i, 16384).value = i
      ws.mergeCellsWithoutStyle('XFA1:XFB1048576')
      expect(ws.model.rows).to.have.lengthOf(3000)
      expect(ws.actualColumnCount).to.equal(2)
    })

    it('inserts more rows than a call can have arguments', () => {
      ws.insertRows(6, new Array(150000).fill([6]))
      expect(ws.rowCount).to.equal(150005)
      ws.duplicateRow(5, 150000)
      expect(ws.getCell('A150005').value).to.equal(5)
    }).timeout(10000)

    it('inserts columns without the rows that are not there', () => {
      ws.getCell('B1048576').value = 'last'
      ws.spliceColumns(2, 0, ['new'], [undefined, , null, 'too'])

      expect(ws.getRow(1).values).to.deep.equal([, 1, 'new'])
      expect(ws.getCell('C4').value).to.equal('too')
      expect(ws.getCell('D1048576').value).to.equal('last')
      expect(ws.findRow(6)).to.be.undefined()
      ws.spliceColumns(1, 0, [, , , , , , , 8])
      expect(ws.findRow(7)).to.be.undefined()
      expect(ws.findRow(8).values).to.deep.equal([, 8])
    })

    it('gives a new row the style of the empty cells above it', () => {
      ws.getRow(1).font = { size: 9 }
      ws.getCell('C1').font = { size: 8 }
      ws.getCell('E1').value = 1
      ws.insertRow(2, [1, 2, 3, , , 6], 'i+')
      const sizes = ['A2', 'B2', 'C2', 'D2', 'E2', 'F2'].map(
        (address) => ws.getCell(address).font?.size,
      )
      expect(sizes).to.deep.equal([9, 9, 8, 9, 9, undefined])
      ws.getCell('C2').font = { size: 20 }
      expect(ws.getCell('C1').font).to.deep.equal({ size: 8 })

      ws.insertRow(2, [1, 2, 3], 'i')
      expect(ws.getCell('A2').font).to.deep.equal({ size: 9 })
      expect(ws.getCell('C2').font).to.be.undefined()
    })

    it('gives the copies of a row a style of their own', () => {
      ws.getCell('A1').font = { size: 8 }
      ws.getRow(1).font = { size: 9 }
      ws.duplicateRow(1, 2, true)
      ws.getCell('A2').font = { size: 20 }
      ws.getRow(2).alignment = { wrapText: true }

      expect(ws.getCell('A1').font.size).to.equal(9)
      expect(ws.getCell('A3').font.size).to.equal(9)
      expect(ws.getRow(1).alignment).to.be.undefined()
      expect(ws.getRow(3).font.size).to.equal(9)
    })

    it('gives a merge in a copy the style of the copied row', () => {
      ws.getRow(1).font = { size: 9 }
      ws.getCell('E1').value = 1
      ws.mergeCells('C2:C3')
      ws.duplicateRow(1, 1)

      expect(ws.getCell('C2').font).to.deep.equal({ size: 9 })
      expect(ws.model.merges).to.deep.equal(['C2:C3'])
    })

    it('leaves no style of a removed row in a cell that was merged', () => {
      ws.mergeCells('B1:B3')
      ws.getRow(1).font = { bold: true }
      ws.spliceRows(1, 3)
      expect(columnA()).to.deep.equal([4, 5])
      expect(ws.getCell('B1').style).to.deep.equal({})
    })

    it('takes a text for a number', () => {
      ws.spliceRows('2', '1')
      ws.duplicateRow('4')
      expect(columnA()).to.deep.equal([1, 3, 4, 5, 5])
      ws.duplicateRow('1', '2')
      expect(columnA()).to.deep.equal([1, 1, 1, 5, 5])
      ws.getRow(2).font = { bold: true }
      expect(ws.insertRow('2', ['a'], 'o').font.bold).to.be.true()
      expect(ws.insertRows('2', [['b'], ['c']], 'o')).to.have.lengthOf(2)
      expect(columnA()).to.deep.equal([1, 'b', 'c', 'a', 1, 1, 5, 5])
      expect(ws.getRow(2).font.bold).to.be.true()
      ws.spliceColumns('1', '1', ['new'])
      expect(columnA()).to.deep.equal(['new'])
    })

    it('has all columns in its dimensions', () => {
      ws.getRow(6).height = 20
      ws.getCell('D7').value = 7
      expect(ws.model.dimensions.range).to.equal('A1:D7')
    })

    it('moves all of a row', () => {
      const row = ws.getRow(3)
      row.height = 40
      row.hidden = true
      row.outlineLevel = 2
      row.getCell(1).note = 'note'
      const expectRow = (number, hidden) => {
        const { height, outlineLevel } = ws.getRow(number)
        expect(!!ws.getRow(number).hidden).to.equal(hidden)
        expect(height).to.equal(hidden ? 40 : undefined)
        expect(outlineLevel).to.equal(hidden ? 2 : 0)
        expect(ws.getCell(number, 1).note).to.equal(hidden ? 'note' : undefined)
      }

      ws.insertRow(3, ['new'])
      expectRow(3, false)
      expectRow(4, true)
      ws.spliceRows(1, 2)
      expectRow(1, false)
      expectRow(2, true)
      expectRow(3, false)
    })

    it('moves a merge as far as its row', () => {
      ws.mergeCells('A4:B4')
      ws.spliceRows(2, 1, ['x'], ['y'])

      expect(columnA()).to.deep.equal([1, 'x', 'y', 3, 4, 5])
      expect(ws.getCell('B5').master).to.equal(ws.getCell('A5'))
      expect(ws.getCell('B6').isMerged).to.be.false()
    })

    it('ends a merge above the rows inserted in it', async () => {
      ws.mergeCells('A2:A5')
      ws.insertRow(4, [7])
      expect(columnA()).to.deep.equal([1, 2, 2, 7])
      expect(ws.getCell('A3').master).to.equal(ws.getCell('A2'))
      ;['A4', 'A5', 'A6'].forEach((address) => {
        expect(ws.getCell(address).isMerged).to.be.false()
      })

      // merges on top of each other could not be loaded again
      const loaded = new Excel.Workbook()
      await loaded.xlsx.load(await ws.workbook.xlsx.writeBuffer())
      expect(loaded.worksheets[0].model.merges).to.deep.equal(['A2:A3'])
    })

    it('replaces as many rows or columns as there are new ones without a count', () => {
      ws.spliceRows(2, undefined, ['new'], ['too'])
      expect(columnA()).to.deep.equal([1, 'new', 'too', 4, 5])
      ws.getRow(1).height = 40
      ws.duplicateRow(1)
      expect(columnA()).to.deep.equal([1, 1, 'too', 4, 5])
      expect(ws.getRow(2).height).to.equal(40)
      ws.spliceColumns(1, undefined, ['x'])
      expect(columnA()).to.deep.equal(['x'])
    })

    it('does nothing without a start', () => {
      ws.workbook.definedNames.add('blort!$A$1', 'name')
      ws.spliceRows(undefined, 1)
      ws.spliceRows()
      ws.spliceColumns(NaN, 1)

      expect(columnA()).to.deep.equal([1, 2, 3, 4, 5])
      expect(ws.getCell('A1').name).to.equal('name')
      expect(() => ws.insertRow(undefined, [1])).to.throw('Invalid Address')
    })

    it('counts no cells that are gone as merged', () => {
      const isMerged = (range, method, ...args) => {
        const sheet = new Excel.Workbook().addWorksheet('merged')
        sheet.getCell('C1').value = 1
        sheet.getCell('C9').value = 9
        sheet.mergeCells(range)
        sheet[method](...args)
        return sheet.getCell(range.split(':')[0]).isMerged
      }

      expect(isMerged('A1:B2', 'spliceRows', 1, 1)).to.be.false()
      expect(isMerged('A1:A3', 'spliceRows', 2, 2)).to.be.false()
      expect(isMerged('A8:A9', 'spliceRows', 9, 1)).to.be.false()
      expect(isMerged('A5:B7', 'spliceRows', 4, 0, [], [])).to.be.false()
      expect(isMerged('D1:D2', 'spliceColumns', 3, 0, [])).to.be.false()

      ws.mergeCells('A1:C1')
      ws.getRow(1).splice(2, 2)
      expect(ws.getCell('A1').isMerged).to.be.false()

      // but the first cell of a big merge stays
      ws.mergeCellsWithoutStyle('F1:F200000')
      ws.getCell('F2').value = 1
      ws.getRow(1).splice(6, 1)
      ws.getCell('F2').value = 2
      expect(ws.getCell('F1').value).to.equal(2)
    })

    it('inserts all values of a column', () => {
      ws.spliceColumns(1, 0, [0, false, '', 'a', 'b', 'c', 'd'])

      expect(columnA()).to.deep.equal([0, false, '', 'a', 'b', 'c', 'd'])
      expect(ws.getCell('B5').value).to.equal(5)

      // or none, if it is no array
      ws.spliceColumns(1, 0, {})
      expect(ws.getCell('C5').value).to.equal(5)
    })

    it('ends the columns at the last one', () => {
      ws.getColumn(16384).width = 20
      ws.spliceColumns(1, 0, ['x'])

      expect(ws.columns).to.have.lengthOf(16384)
      ws.spliceColumns(1, 1)
      expect(ws.columns.length).to.be.at.most(16384)
    })

    it('resets the columns that are new or left over', () => {
      const hidden = () => ws.columns.map((column) => column.hidden)
      ws.columns = [{ key: 'a' }, { key: 'b' }, { key: 'c', hidden: true }]

      ws.spliceColumns(3, 0, ['x'])
      expect(hidden()).to.deep.equal([false, false, false, true])
      ws.spliceColumns(4, 1)
      expect(hidden()).not.to.include(true)
      expect(ws.getColumnKey('c')).to.be.undefined()
    })

    it('fails before it moves a row', () => {
      expect(() => ws.insertRow(1, Array(16385).fill(1))).to.throw(
        'out of bounds',
      )
      expect(columnA()).to.deep.equal([1, 2, 3, 4, 5])

      // JSON has no text for a BigInt
      expect(() => ws.insertRow(1, ['x', 1n])).to.throw('BigInt')
      expect(() => ws.spliceColumns(1, 0, ['x', 1n])).to.throw('BigInt')
      expect(columnA()).to.deep.equal([1, 2, 3, 4, 5])
    })

    it('leaves out an empty row that would go over the edge', () => {
      ws.getRow(1048576).height = 20
      ws.insertRow(1, ['new'])

      expect(ws.rowCount).to.equal(6)
      expect(ws.lastRow.number).to.equal(6)
      expect(columnA()).to.deep.equal(['new', 1, 2, 3, 4, 5])
    })

    it('works without columns', () => {
      const { model } = new Excel.Workbook().addWorksheet('empty')
      ws.model = model
      ws.spliceColumns(1, 1)
      ws.spliceColumns(1, 0, ['x'])

      expect(ws.getCell('A1').value).to.equal('x')
    })
  })
})
