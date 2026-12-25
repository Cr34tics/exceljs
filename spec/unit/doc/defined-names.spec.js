const DefinedNames = verquire('doc/defined-names')
const colCache = verquire('utils/col-cache')

describe('DefinedNames', () => {
  it('adds names for cells', () => {
    const dn = new DefinedNames()

    dn.add('blort!A1', 'foo')
    expect(dn.getNames('blort!A1')).to.deep.equal(['foo'])
    expect(dn.getNames('blort!$A$1')).to.deep.equal(['foo'])

    dn.add('blort!$B$4', 'bar')
    expect(dn.getNames('blort!B4')).to.deep.equal(['bar'])
    expect(dn.getNames('blort!$B$4')).to.deep.equal(['bar'])

    dn.add("'blo rt'!$B$4", 'bar')
    expect(dn.getNames("'blo rt'!$B$4")).to.deep.equal(['bar'])
    dn.add("'blo ,!rt'!$B$4", 'bar')
    expect(dn.getNames("'blo ,!rt'!$B$4")).to.deep.equal(['bar'])
  })

  it('removes names for cells', () => {
    const dn = new DefinedNames()

    dn.add('blort!A1', 'foo')
    dn.add('blort!A1', 'bar')
    dn.remove('blort!A1', 'foo')

    expect(dn.getNames('blort!A1')).to.deep.equal(['bar'])
  })

  // get ranges example
  it('gets the right ranges for a name', () => {
    const dn = new DefinedNames()

    dn.add('blort!A1', 'vertical')
    dn.add('blort!A2', 'vertical')
    dn.add('blort!A3', 'vertical')

    dn.add('blort!C1', 'horizontal')
    dn.add('blort!D1', 'horizontal')
    dn.add('blort!E1', 'horizontal')

    dn.add('blort!C3', 'square')
    dn.add('blort!D3', 'square')
    dn.add('blort!C4', 'square')
    dn.add('blort!D4', 'square')

    dn.add('other!A1', 'single')

    expect(dn.getRanges('vertical')).to.deep.equal({
      name: 'vertical',
      ranges: ['blort!$A$1:$A$3'],
    })
    expect(dn.getRanges('horizontal')).to.deep.equal({
      name: 'horizontal',
      ranges: ['blort!$C$1:$E$1'],
    })
    expect(dn.getRanges('square')).to.deep.equal({
      name: 'square',
      ranges: ['blort!$C$3:$D$4'],
    })
    expect(dn.getRanges('single')).to.deep.equal({
      name: 'single',
      ranges: ['other!$A$1'],
    })
  })

  it('splices', () => {
    const dn = new DefinedNames()
    dn.add('vertical!A1', 'vertical')
    dn.add('vertical!A2', 'vertical')
    dn.add('vertical!A3', 'vertical')
    dn.add('vertical!A4', 'vertical')

    dn.add('horizontal!A1', 'horizontal')
    dn.add('horizontal!B1', 'horizontal')
    dn.add('horizontal!C1', 'horizontal')
    dn.add('horizontal!D1', 'horizontal')
    ;['A', 'B', 'C', 'D'].forEach((col) => {
      ;[1, 2, 3, 4].forEach((row) => {
        dn.add(`square!${col}${row}`, 'square')
      })
    })

    dn.add('single!A1', 'singleA1')
    dn.add('single!D1', 'singleD1')
    dn.add('single!A4', 'singleA4')
    dn.add('single!D4', 'singleD4')

    dn.spliceRows('vertical', 2, 2, 1)
    dn.spliceColumns('horizontal', 2, 2, 1)
    dn.spliceRows('square', 2, 2, 1)
    dn.spliceColumns('square', 2, 2, 1)
    dn.spliceRows('single', 2, 2, 1)
    dn.spliceColumns('single', 2, 2, 1)

    expect(dn.getRanges('vertical')).to.deep.equal({
      name: 'vertical',
      ranges: ['vertical!$A$1', 'vertical!$A$3'],
    })
    expect(dn.getRanges('horizontal')).to.deep.equal({
      name: 'horizontal',
      ranges: ['horizontal!$A$1', 'horizontal!$C$1'],
    })
    expect(dn.getRanges('square')).to.deep.equal({
      name: 'square',
      ranges: ['square!$A$1', 'square!$C$1', 'square!$A$3', 'square!$C$3'],
    })
    expect(dn.getRanges('singleA1')).to.deep.equal({
      name: 'singleA1',
      ranges: ['single!$A$1'],
    })
    expect(dn.getRanges('singleD1')).to.deep.equal({
      name: 'singleD1',
      ranges: ['single!$C$1'],
    })
    expect(dn.getRanges('singleA4')).to.deep.equal({
      name: 'singleA4',
      ranges: ['single!$A$3'],
    })
    expect(dn.getRanges('singleD4')).to.deep.equal({
      name: 'singleD4',
      ranges: ['single!$C$3'],
    })
  })

  it('creates matrix from model', () => {
    const dn = new DefinedNames()

    dn.model = []
    dn.add('blort!A1', 'bar')
    dn.remove('blort!A1', 'foo')

    expect(dn.getNames('blort!A1')).to.deep.equal(['bar'])
  })

  it('skips values with invalid range', () => {
    const dn = new DefinedNames()
    dn.model = [
      { name: 'eq', ranges: ['"="'] },
      { name: 'ref', ranges: ['#REF!'] },
      { name: 'row 0', ranges: ['Sheet3!$A$0:$B$2'] },
      { name: 'single', ranges: ['Sheet3!$A$1'] },
      { name: 'range', ranges: ['Sheet3!$A$2:$F$2228'] },
    ]

    expect(dn.model).to.deep.equal([
      { name: 'single', ranges: ['Sheet3!$A$1'] },
      { name: 'range', ranges: ['Sheet3!$A$2:$F$2228'] },
    ])
  })

  it('reads small letters as capitals', () => {
    const dn = new DefinedNames()
    dn.model = [
      { name: 'range', ranges: ['Sheet3!$a$1:$b$200000'] },
      { name: 'columns', ranges: ['Sheet3!$c:$d'] },
    ]
    dn.add('Sheet3!e5', 'cell')

    expect(dn.model).to.deep.equal([
      { name: 'range', ranges: ['Sheet3!$A$1:$B$200000'] },
      { name: 'columns', ranges: ['Sheet3!$C$1:$D$1048576'] },
      { name: 'cell', ranges: ['Sheet3!$E$5'] },
    ])
  })

  it('takes a text or a location everywhere', () => {
    const location = colCache.decodeEx('s!B2')
    ;['s!B2', location].forEach((place) => {
      const dn = new DefinedNames()
      dn.add(place, 'a')
      dn.addEx(place, 'b')
      dn.add('s!A1:C3', 'c')
      expect(dn.getNames(place)).to.deep.equal(['a', 'b', 'c'])
      expect(dn.getNamesEx(place)).to.deep.equal(['a', 'b', 'c'])
      dn.remove(place, 'a')
      dn.removeEx(place, 'b')
      expect(dn.getNames('s!B2')).to.deep.equal(['c'])
      dn.removeAllNames(place)
      expect(dn.getNames('s!B2')).to.deep.equal([])
      expect(dn.getNames('s!A1')).to.deep.equal(['c'])
    })
  })

  it('does not add half a range', () => {
    const dn = new DefinedNames()
    ;['S!A1:B', 'S!A:B5', 'S!A0:B5'].forEach((range) => dn.add(range, 'n'))
    expect(dn.model).to.deep.equal([])
  })

  describe('with a range of more than 100,000 cells', () => {
    let dn
    beforeEach(() => {
      dn = new DefinedNames()
      dn.model = [{ name: 'big', ranges: ['s!$B$2:$D$1048576'] }]
    })

    const expectRanges = (...ranges) => {
      expect(dn.getRanges('big')).to.deep.equal({ name: 'big', ranges })
    }

    it('names each of its cells', () => {
      expect(dn.getNames('s!B2')).to.deep.equal(['big'])
      expect(dn.getNames('s!D1048576')).to.deep.equal(['big'])
      expect(dn.getNames('s!E500')).to.deep.equal([])
      expect(dn.getNames('other!C500')).to.deep.equal([])
    })

    it('adds and removes one cell', () => {
      dn.remove('s!C500', 'big')
      expect(dn.getNames('s!C500')).to.deep.equal([])
      expectRanges(
        's!$B$2:$D$499',
        's!$B$500',
        's!$D$500',
        's!$B$501:$D$1048576',
      )

      dn.add('s!C500', 'big')
      dn.add('s!C500', 'big')
      expectRanges('s!$B$2:$D$1048576')

      dn.add('s!B1:D1', 'big')
      dn.add('s!F1', 'big')
      expectRanges('s!$B$1:$D$1048576', 's!$F$1')
    })

    it('splices', () => {
      dn.spliceRows('other', 1, 1, 0)
      dn.spliceColumns('other', 1, 1, 0)
      expectRanges('s!$B$2:$D$1048576')

      // it can't go on after the last row
      dn.spliceRows('s', 1, 0, 1)
      expectRanges('s!$B$3:$D$1048576')
      dn.spliceRows('s', 2, 3, 1)
      expectRanges('s!$B$3:$D$1048574')
      dn.spliceColumns('s', 1, 1, 0)
      expectRanges('s!$A$3:$C$1048574')

      // as in a small range, inserted cells don't have the name
      dn.spliceRows('s', 5, 1, 2)
      expectRanges('s!$A$3:$C$4', 's!$A$7:$C$1048575')
      dn.spliceColumns('s', 2, 0, 1)
      expectRanges(
        's!$A$3:$A$4',
        's!$C$3:$D$4',
        's!$A$7:$A$1048575',
        's!$C$7:$D$1048575',
      )

      dn.spliceColumns('s', 1, 4, 0)
      expectRanges()
    })

    it('keeps whole columns and rows', () => {
      dn.model = [{ name: 'big', ranges: ['s!$B$1:$C$1048576'] }]
      dn.spliceRows('s', 1, 0, 1)
      dn.spliceRows('s', 5, 2, 1)
      expectRanges('s!$B$1:$C$1048576')

      // whole rows also if there are only a few
      dn.model = [{ name: 'big', ranges: ['s!$A$1:$XFD$10', 's!$20:$20'] }]
      dn.add('s!$30:$30', 'big')
      dn.spliceColumns('s', 1, 0, 1)
      expectRanges('s!$A$1:$XFD$10', 's!$A$20:$XFD$20', 's!$A$30:$XFD$30')
    })

    it('adds and removes a range', () => {
      dn.add('s!F1', 'big')
      dn.add('s!$F$1:$XFD$1048576', 'big')
      expectRanges('s!$F$1:$XFD$1048576', 's!$B$2:$D$1048576')

      dn.remove('s!A1:XFD9', 'big')
      dn.remove('other!A1:XFD1048576', 'big')
      expectRanges('s!$B$10:$D$1048576', 's!$F$10:$XFD$1048576')
    })

    it('does not get a range for each row that loses a cell', () => {
      dn.model = [{ name: 'big', ranges: ['s!$A$1:$J$20000'] }]
      for (let row = 1; row <= 50; row++) dn.remove(`s!C${row}`, 'big')

      expect(dn.getMatrix('big').bigRanges.size).to.equal(1)
      expectRanges('s!$A$1:$B$50', 's!$D$1:$J$50', 's!$A$51:$J$20000')
    })

    it('is not slow with many of them and many cells', () => {
      const names = Array.from({ length: 20000 }, (none, i) => i + 1)
      const rows = names.map((i) => `s!$${2 * i}:$${2 * i}`)
      const cells = names.map((i) => `s!$A$${2 * i + 1}`)
      dn.model = [{ name: 'big', ranges: [...rows, ...cells] }]
      expect(dn.getMatrix('big').bigRanges.size).to.equal(20000)
    })

    it('can have very many of them', function () {
      this.timeout(20000)
      const ranges = Array(200000).fill('s!$A$1:$B$1048576')
      dn.model = [{ name: 'big', ranges }]
      expectRanges('s!$A$1:$B$1048576')
    })
  })

  it('has names of whole columns and rows', () => {
    const dn = new DefinedNames()
    dn.model = [
      { name: 'columns', ranges: ['s!$A:$B'] },
      { name: 'rows', ranges: ['s!$1:$3'] },
    ]
    dn.add('s!$D:$D', 'columns')

    expect(dn.model).to.deep.equal([
      {
        name: 'columns',
        ranges: ['s!$A$1:$B$1048576', 's!$D$1:$D$1048576'],
      },
      { name: 'rows', ranges: ['s!$A$1:$XFD$3'] },
    ])
  })

  it('leaves out formulas', () => {
    const dn = new DefinedNames()
    const names = {
      offset: ['OFFSET(s!$A$1', '0', '0', '5', '1)'],
      sum: ['SUM(s!$A$1:$A$2)'],
      if: ['IF(s!$A$1', 's!$B$2', '3)'],
      plus: ['s!$A$1+1'],
      minus: ['-s!$A$1'],
      partly: ['s!$A$1', 's!#REF!'],
      quoted: ["'(it''s), a+b'!$A$1", "'(it''s), a+b'!$C$1:$C$2"],
      workbook: ["'[1]s'!$A$1"],
    }
    dn.model = Object.entries(names).map(([name, ranges]) => ({ name, ranges }))

    expect(dn.model).to.deep.equal([
      { name: 'partly', ranges: ['s!$A$1'] },
      { name: 'quoted', ranges: names.quoted },
      { name: 'workbook', ranges: names.workbook },
    ])
  })

  it('is not slow with many cells in the last column', () => {
    const ranges = Array.from({ length: 3000 }, (_, i) => `s!$XFD$${2 * i + 1}`)
    const dn = new DefinedNames()
    dn.model = [{ name: 'n', ranges }]

    expect(dn.model).to.deep.equal([{ name: 'n', ranges }])
  })

  it('is not slow with large gaps between the cells', () => {
    const dn = new DefinedNames()
    dn.add('s!$A$1:$A$90000', 'n')
    for (let row = 92000; row < 1000000; row += 2000) dn.add(`s!$A$${row}`, 'n')

    expect(dn.getRanges('n').ranges).to.have.lengthOf(1 + 454)
  })

  it('is not slow when each cell of a row loses its name', () => {
    const dn = new DefinedNames()
    dn.add('s!$A$1:$XFC$1', 'n')
    for (let col = 1; col < 16384; col++) {
      dn.remove(`s!${colCache.n2l(col)}1`, 'n')
    }
    expect(dn.model).to.deep.equal([])
  })

  it('is not slow with many digits', () => {
    const digits = '1'.repeat(200000)
    const dn = new DefinedNames()
    dn.model = [
      { name: 'cell', ranges: [`$A${digits}-`] },
      { name: 'sheet', ranges: [`r${digits}x!$A$1`] },
    ]

    expect(dn.model).to.have.lengthOf(1)
  })

  it('quotes a sheet name that looks like something else', () => {
    const range = (sheetName) => {
      const dn = new DefinedNames()
      dn.addEx({ sheetName, address: 'A1', row: 1, col: 1 }, 'n')
      return dn.getRanges('n').ranges[0]
    }

    ;['2020', '1st', 'Q1', 'xfd9', 'R1C1', 'rc', 'C'].forEach((name) => {
      expect(range(name)).to.equal(`'${name}'!$A$1`)
    })
    ;['Sheet1', 's', 'Data', 'ABCD1'].forEach((name) => {
      expect(range(name)).to.equal(`${name}!$A$1`)
    })
  })

  it('has names on a sheet with an apostrophe', () => {
    const dn = new DefinedNames()
    dn.addEx({ sheetName: "it's", address: 'A1', row: 1, col: 1 }, 'n')
    const ranges = ["'it''s'!$A$1"]
    expect(dn.model).to.deep.equal([{ name: 'n', ranges }])

    dn.model = [{ name: 'n', ranges }]
    expect(dn.getNamesEx({ sheetName: "it's", row: 1, col: 1 })).to.deep.equal([
      'n',
    ])
  })

  it('has names on a sheet with the name of a built-in property', () => {
    ;['constructor', '__proto__'].forEach((sheetName) => {
      const dn = new DefinedNames()
      dn.add('s!A1', 'n')
      dn.add(`${sheetName}!A1`, 'x')
      expect(dn.getNames(`${sheetName}!A1`)).to.deep.equal(['x'])

      dn.remove(`${sheetName}!A1`, 'x')
      dn.remove(`${sheetName}!A1`, 'n')
      expect(dn.model).to.deep.equal([{ name: 'n', ranges: ['s!$A$1'] }])
    })
  })

  it('removes a range', () => {
    const dn = new DefinedNames()
    dn.add('s!A1:B5', 'n')
    dn.remove('s!$A$1:$B$2', 'n')
    // these are no cells
    ;['s!A', 's!4'].forEach((address) => dn.remove(address, 'n'))

    expect(dn.getRanges('n').ranges).to.deep.equal(['s!$A$3:$B$5'])
  })

  it('does not go beyond the last row and column', () => {
    const dn = new DefinedNames()
    for (let i = 0; i < 200; i++) {
      dn.add('s!A1048575:B1048576', `n${i}`)
    }
    dn.add('s!XFD1', 'last')

    dn.spliceRows('s', 5, 0, 1)
    expect(dn.getRanges('n0').ranges).to.deep.equal(['s!$A$1048576:$B$1048576'])
    dn.spliceColumns('s', 1, 0, 1)
    expect(dn.getRanges('n199').ranges).to.deep.equal([
      's!$B$1048576:$C$1048576',
    ])
    expect(dn.getRanges('last').ranges).to.deep.equal([])
  })

  it('keeps small ranges as ranges after 1,000,000 cells', () => {
    const dn = new DefinedNames()
    // 4 cells, and as many again and more for 4 rows
    const made = { cells: 1000000 - 17 }
    const ranges = ['s!$F$1:$F$4', 's!$B$2:$D$3', 's!$H$1']
    dn._setModel([{ name: 'n', ranges }], made)

    const cells = []
    dn.forEach((name, { address }) => cells.push(address))
    expect(cells).to.have.members(['F1', 'F2', 'F3', 'F4', 'H1'])
    expect(dn.getNames('s!D3')).to.deep.equal(['n'])
    expect(dn.getNames('s!E3')).to.deep.equal([])
    expect(dn.getNames('D3')).to.deep.equal([])
    expect(dn.getRanges('n').ranges).to.have.members(ranges)

    // cells beside a range join it in the model only
    dn.add('s!E2:E3', 'n')
    expect(dn.getRanges('n').ranges).to.include('s!$B$2:$E$3')
    const [range] = dn.getMatrix('n').bigRanges
    expect(range.range).to.equal('s!B2:D3')
    dn.remove('s!E2:E3', 'n')

    dn.remove('s!C2', 'n')
    expect(dn.getNames('s!C2')).to.deep.equal([])
    dn.spliceRows('s', 1, 0, 1)
    dn.spliceColumns('s', 5, 1, 0)
    expect(dn.getRanges('n').ranges).to.have.members([
      's!$E$2:$E$5',
      's!$B$3:$B$4',
      's!$D$3:$D$4',
      's!$C$4',
      's!$G$2',
    ])
  })

  it('counts the cells of all names', () => {
    const dn = new DefinedNames()
    // whole rows get no cells, so they don't count
    const rows = Array.from(Array(10).keys(), (i) => ({
      name: `rows${i}`,
      ranges: ['s!$1:$6'],
    }))
    dn.model = [
      ...rows,
      { name: 'a', ranges: ['s!$A$1:$A$99999', 's!$B$1:$B$99999'] },
      { name: 'b', ranges: ['s!$C$1:$C$99999'] },
    ]

    const names = new Set()
    dn.forEach((name) => names.add(name))
    expect([...names]).to.deep.equal(['a'])
    expect(dn.getNames('s!C99999')).to.deep.equal(['b'])
  })

  it('has a name for a great many small ranges and cells', function () {
    this.timeout(5000)
    const dn = new DefinedNames()
    const each = (count, range) => Array.from(Array(count).keys(), range)
    const ranges = [
      ...each(40000, (i) => `s!$A$${i + 1}:$B$${i + 1}`),
      ...each(20000, (i) => `s!$D$${i + 1}`),
      // no cells, because there is no row 0
      ...each(5000, (i) => `s!$E$0:$E$${1048576 - i}`),
    ]
    dn._setModel([{ name: 'n', ranges }], { cells: 1000000 })

    expect(dn.model).to.deep.equal([
      { name: 'n', ranges: ['s!$A$1:$B$40000', 's!$D$1:$D$20000'] },
    ])

    // and each cell can lose it or get it
    for (let row = 1; row <= 10000; row++) {
      dn.remove(`s!$B$${row}`, 'n')
      dn.add(`s!$C$${row}`, 'n')
    }
    expect(dn.getRanges('n').ranges).to.have.members([
      's!$A$1:$A$10000',
      's!$C$1:$D$10000',
      's!$A$10001:$B$40000',
      's!$D$10001:$D$20000',
    ])
  })
})
