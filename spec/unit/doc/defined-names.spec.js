const DefinedNames = verquire('doc/defined-names')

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
      { name: 'lower', ranges: ['Sheet3!$a$1:$b$200000'] },
      { name: 'single', ranges: ['Sheet3!$A$1'] },
      { name: 'range', ranges: ['Sheet3!$A$2:$F$2228'] },
    ]

    expect(dn.model).to.deep.equal([
      { name: 'single', ranges: ['Sheet3!$A$1'] },
      { name: 'range', ranges: ['Sheet3!$A$2:$F$2228'] },
    ])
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
  })
})
