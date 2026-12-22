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
    })

    it('is not slow if the only cells are far to the right', () => {
      for (let i = 6; i <= 3000; i++) ws.getCell(i, 16384).value = i
      ws.mergeCellsWithoutStyle('XFA1:XFB1048576')
      expect(ws.model.rows).to.have.lengthOf(3000)
      expect(ws.actualColumnCount).to.equal(2)
    })

    it('takes a text for a number', () => {
      ws.spliceRows('2', '1')
      expect(columnA()).to.deep.equal([1, 3, 4, 5])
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

    it('inserts all values of a column', () => {
      ws.spliceColumns(1, 0, [0, false, '', 'a', 'b', 'c', 'd'])

      expect(columnA()).to.deep.equal([0, false, '', 'a', 'b', 'c', 'd'])
      expect(ws.getCell('B5').value).to.equal(5)
    })

    it('ends the columns at the last one', () => {
      ws.getColumn(16384).width = 20
      ws.spliceColumns(1, 0, ['x'])

      expect(ws.columns).to.have.lengthOf(16384)
      ws.spliceColumns(1, 1)
      expect(ws.columns).to.have.lengthOf(16384)
    })

    it('resets the columns that are new or left over', () => {
      const hidden = () => ws.columns.map((column) => column.hidden)
      ws.columns = [{ key: 'a' }, { key: 'b' }, { key: 'c', hidden: true }]

      ws.spliceColumns(3, 0, ['x'])
      expect(hidden()).to.deep.equal([false, false, false, true])
      ws.spliceColumns(4, 1)
      expect(hidden()).to.deep.equal([false, false, false, false])
      expect(ws.getColumnKey('c')).to.be.undefined()
    })

    it('fails before it moves a row', () => {
      expect(() => ws.insertRow(1, Array(16385).fill(1))).to.throw(
        'out of bounds',
      )
      expect(columnA()).to.deep.equal([1, 2, 3, 4, 5])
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
