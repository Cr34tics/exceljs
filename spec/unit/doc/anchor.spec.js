const { createSheetMock } = require('../../utils/index')

const Anchor = verquire('doc/anchor')
const Excel = verquire('exceljs')

describe('Anchor', () => {
  describe('colWidth', () => {
    it('should colWidth equals 640000 when worksheet is undefined', () => {
      const anchor = new Anchor()
      expect(anchor.colWidth).to.equal(640000)
    })
    it('should colWidth equals 640000 when column has not set custom width', () => {
      const anchor = new Anchor(createSheetMock())
      expect(anchor.colWidth).to.equal(640000)
    })
    it('should colWidth equals column width', () => {
      const worksheet = createSheetMock()
      const anchor = new Anchor(worksheet)
      worksheet.addColumn(anchor.nativeCol + 1, {
        width: 10,
      })
      expect(anchor.colWidth).to.equal(
        worksheet.getColumn(anchor.nativeCol + 1).width * 10000,
      )
    })
    it('should colWidth equals 640000 when column has a width of 9', () => {
      const properties = { defaultColWidth: 8.6 }
      const worksheet = new Excel.Workbook().addWorksheet('S', { properties })
      worksheet.getColumn(1).width = 9
      expect(new Anchor(worksheet).colWidth).to.equal(640000)
    })
  })
  describe('rowHeight', () => {
    it('should rowHeight equals 180000 when worksheet is undefined', () => {
      const anchor = new Anchor()
      expect(anchor.rowHeight).to.equal(180000)
    })
    it('should rowHeight equals 180000 when row has not set height', () => {
      const anchor = new Anchor(createSheetMock())
      expect(anchor.rowHeight).to.equal(180000)
    })
    it('should rowHeight equals row height', () => {
      const worksheet = createSheetMock()
      worksheet.getRow(1).height = 10

      const anchor = new Anchor(worksheet)
      expect(anchor.rowHeight).to.equal(worksheet.getRow(1).height * 10000)
    })
  })
  // GHSA-cqmf-h7c5-g7xx: an index from a file can be huge
  it('should not create the column and row it is at', () => {
    const read = (nativeCol, nativeRow) => {
      const worksheet = new Excel.Workbook().addWorksheet('S')
      const { col, row } = new Anchor(worksheet, {
        nativeCol,
        nativeColOff: 320000,
        nativeRow,
        nativeRowOff: 90000,
      })
      const { columns, rowCount } = worksheet
      return [col, row, columns && columns.length, rowCount]
    }
    expect(read(2, 1)).to.deep.equal([2.5, 1.5, null, 0])
    expect(read(1e9, 1e9)).to.deep.equal([1e9 + 0.5, 1e9 + 0.5, null, 0])
  })
  it('should create the columns and rows where a program places an image', () => {
    const place = (range) => {
      const worksheet = new Excel.Workbook().addWorksheet('S')
      worksheet.addImage(0, range)
      const { columns } = worksheet
      // rows that are added later go below the image
      return [columns && columns.length, worksheet.addRow(['x']).number]
    }
    const ext = { width: 9, height: 9 }
    expect(place('A1:C4')).to.deep.equal([4, 6])
    expect(place({ tl: { col: 1.5, row: 2.5 }, ext })).to.deep.equal([2, 4])
    expect(place({ tl: { col: 1e9, row: 1e9 }, ext })).to.deep.equal([null, 1])
  })
  it('should have no offset in a column or row of size 0', () => {
    const worksheet = createSheetMock()
    worksheet.getColumn(1).width = 0
    worksheet.getRow(1).height = 0
    const anchor = new Anchor(worksheet, { col: 0.5, row: 0.5 })
    expect([anchor.nativeColOff, anchor.nativeRowOff]).to.deep.equal([0, 0])
    expect([anchor.col, anchor.row]).to.deep.equal([0, 0])
  })
  describe('resize worksheet`s cells', () => {
    const context = this
    before(() => {
      context.worksheet = createSheetMock()
      context.worksheet.getColumn(1).width = 20
      context.worksheet.getRow(1).height = 20

      context.anchor = new Anchor(context.worksheet, { col: 0.6, row: 0.6 })
    })

    it('should update colWidth', () => {
      const pre = context.anchor.colWidth
      context.worksheet.getColumn(1).width *= 2
      expect(context.anchor.colWidth).to.not.equal(pre)
      expect(context.anchor.colWidth).to.equal(pre * 2)
    })
    it('should update rowHeight', () => {
      const pre = context.anchor.rowHeight
      context.worksheet.getRow(1).height *= 2
      expect(context.anchor.rowHeight).to.not.equal(pre)
      expect(context.anchor.rowHeight).to.equal(pre * 2)
    })
    it('should recalculate col', () => {
      const pre = context.anchor.col
      context.worksheet.getColumn(1).width *= 2
      expect(context.anchor.col).to.not.equal(pre)
    })
    it('should recalculate row', () => {
      const pre = context.anchor.row
      context.worksheet.getRow(1).height *= 2
      expect(context.anchor.row).to.not.equal(pre)
    })
    it('should integer part of row and rowOff should be always equals', () => {
      expect(Math.floor(context.anchor.row)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getRow(1).height *= 2
      expect(Math.floor(context.anchor.row)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getRow(1).height /= 4
      expect(Math.floor(context.anchor.row)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getRow(1).height = 0.1
      expect(Math.floor(context.anchor.row)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getRow(1).height = 9999
      expect(Math.floor(context.anchor.row)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
    })
    it('should integer part of col and colOff should be always equals', () => {
      expect(Math.floor(context.anchor.col)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getColumn(1).width *= 2
      expect(Math.floor(context.anchor.col)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getColumn(1).width /= 4
      expect(Math.floor(context.anchor.col)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getColumn(1).width = 0.1
      expect(Math.floor(context.anchor.col)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
      context.worksheet.getColumn(1).width = 9999
      expect(Math.floor(context.anchor.col)).to.equal(
        Math.floor(context.anchor.nativeCol),
      )
    })
    it('should update nativeColOff after col has been changed', () => {
      const pre = context.anchor.nativeColOff
      context.anchor.col -= 0.321
      expect(context.anchor.nativeColOff).to.not.equal(pre)
    })
    it('should update nativeRowOff after row has been changed', () => {
      const pre = context.anchor.nativeRowOff
      context.anchor.row -= 0.321
      expect(context.anchor.nativeColOff).to.not.equal(pre)
    })
  })
})
