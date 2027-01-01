const Range = verquire('doc/range')

describe('Range', () => {
  function check(
    d,
    range,
    $range,
    tl,
    $t$l,
    br,
    $b$r,
    top,
    left,
    bottom,
    right,
    sheetName,
  ) {
    expect(d.range).to.equal(range)
    expect(d.$range).to.equal($range)
    expect(d.tl).to.equal(tl)
    expect(d.$t$l).to.equal($t$l)
    expect(d.br).to.equal(br)
    expect(d.$b$r).to.equal($b$r)
    expect(d.top).to.equal(top)
    expect(d.left).to.equal(left)
    expect(d.bottom).to.equal(bottom)
    expect(d.right).to.equal(right)
    expect(d.toString()).to.equal(range)
    expect(d.sheetName).to.equal(sheetName)
  }

  it('has a valid default value', () => {
    const d = new Range()
    check(d, 'A1:A1', '$A$1:$A$1', 'A1', '$A$1', 'A1', '$A$1', 1, 1, 1, 1)
  })

  it('constructs as expected', () => {
    // check range + rotations
    check(
      new Range('B5:D10'),
      'B5:D10',
      '$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
    )
    check(
      new Range('B10:D5'),
      'B5:D10',
      '$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
    )
    check(
      new Range('D5:B10'),
      'B5:D10',
      '$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
    )
    check(
      new Range('D10:B5'),
      'B5:D10',
      '$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
    )

    check(
      new Range('G7', 'C16'),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range('C7', 'G16'),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range('C16', 'G7'),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range('G16', 'C7'),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )

    check(
      new Range(7, 3, 16, 7),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range(16, 3, 7, 7),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range(7, 7, 16, 3),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range(16, 7, 7, 3),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )

    check(
      new Range([7, 3, 16, 7]),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range([16, 3, 7, 7]),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range([7, 7, 16, 3]),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )
    check(
      new Range([16, 7, 7, 3]),
      'C7:G16',
      '$C$7:$G$16',
      'C7',
      '$C$7',
      'G16',
      '$G$16',
      7,
      3,
      16,
      7,
    )

    check(
      new Range('$B$5:$D$10'),
      'B5:D10',
      '$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
    )
    check(
      new Range('blort!$B$5:$D$10'),
      'blort!B5:D10',
      'blort!$B$5:$D$10',
      'B5',
      '$B$5',
      'D10',
      '$D$10',
      5,
      2,
      10,
      4,
      'blort',
    )
  })

  it('expands properly', () => {
    const d = new Range()

    d.expand(1, 1, 1, 3)
    expect(d.tl).to.equal('A1')
    expect(d.br).to.equal('C1')
    expect(d.toString()).to.equal('A1:C1')

    d.expand(1, 3, 3, 3)
    expect(d.tl).to.equal('A1')
    expect(d.br).to.equal('C3')
    expect(d.toString()).to.equal('A1:C3')
  })

  it("doesn't always include the default row/col", () => {
    const d = new Range()

    d.expand(2, 2, 4, 4)
    expect(d.tl).to.equal('B2')
    expect(d.br).to.equal('D4')
    expect(d.toString()).to.equal('B2:D4')
  })

  it('detects intersections', () => {
    const C3F6 = new Range('C3:F6')

    // touching at corners
    expect(C3F6.intersects(new Range('A1:B2'))).to.be.false()
    expect(C3F6.intersects(new Range('G1:H2'))).to.be.false()
    expect(C3F6.intersects(new Range('A7:B8'))).to.be.false()
    expect(C3F6.intersects(new Range('G7:H8'))).to.be.false()

    // Adjacent to edges
    expect(C3F6.intersects(new Range('A1:H2'))).to.be.false()
    expect(C3F6.intersects(new Range('A1:B8'))).to.be.false()
    expect(C3F6.intersects(new Range('G1:H8'))).to.be.false()
    expect(C3F6.intersects(new Range('A7:H8'))).to.be.false()

    // 1 cell margin
    expect(C3F6.intersects(new Range('A1:H1'))).to.be.false()
    expect(C3F6.intersects(new Range('A1:A8'))).to.be.false()
    expect(C3F6.intersects(new Range('G1:G8'))).to.be.false()
    expect(C3F6.intersects(new Range('A8:G8'))).to.be.false()

    // Adjacent at corners
    expect(C3F6.intersects(new Range('A1:B3'))).to.be.false()
    expect(C3F6.intersects(new Range('A1:C2'))).to.be.false()
    expect(C3F6.intersects(new Range('F1:H2'))).to.be.false()
    expect(C3F6.intersects(new Range('G1:H3'))).to.be.false()
    expect(C3F6.intersects(new Range('A6:B8'))).to.be.false()
    expect(C3F6.intersects(new Range('A7:C8'))).to.be.false()
    expect(C3F6.intersects(new Range('F7:H8'))).to.be.false()
    expect(C3F6.intersects(new Range('G6:H8'))).to.be.false()

    // Adjacent at edges
    expect(C3F6.intersects(new Range('A4:B5'))).to.be.false()
    expect(C3F6.intersects(new Range('D1:E2'))).to.be.false()
    expect(C3F6.intersects(new Range('D7:E8'))).to.be.false()
    expect(C3F6.intersects(new Range('G4:H8'))).to.be.false()

    // intersecting at corners
    expect(C3F6.intersects(new Range('A1:C3'))).to.be.true()
    expect(C3F6.intersects(new Range('F1:H3'))).to.be.true()
    expect(C3F6.intersects(new Range('A6:C8'))).to.be.true()
    expect(C3F6.intersects(new Range('F6:H8'))).to.be.true()

    // slice through middle
    expect(C3F6.intersects(new Range('A4:H5'))).to.be.true()
    expect(C3F6.intersects(new Range('D1:E8'))).to.be.true()

    // inside
    expect(C3F6.intersects(new Range('D4:E5'))).to.be.true()

    // outside
    expect(C3F6.intersects(new Range('A1:H8'))).to.be.true()
  })

  // GHSA-mj37-5928-xq9x
  it('doubles the quotes in a sheet name', () => {
    const range = new Range(1, 1, 2, 2, "Rock'n'roll")
    expect(range.range).to.equal("'Rock''n''roll'!A1:B2")
    expect(range.$shortRange).to.equal("'Rock''n''roll'!$A$1:$B$2")

    const back = new Range(range.range)
    expect(back.sheetName).to.equal("Rock'n'roll")
    expect(back.range).to.equal(range.range)
  })

  it('puts quotes around a sheet name that reads as something else', () => {
    const toString = (sheetName) => `${new Range(1, 1, 2, 2, sheetName)}`
    expect(toString('2024')).to.equal("'2024'!A1:B2")
    expect(toString('1a')).to.equal("'1a'!A1:B2")
    expect(toString('_a')).to.equal("'_a'!A1:B2")
    ;['Q1', 'R7MB22', 'r1c1', 'R', 'C5', 'rc', 'xfd1048576', 'True'].forEach(
      (name) => expect(toString(name)).to.equal(`'${name}'!A1:B2`),
    )
    ;['Sheet1', 'Data', 'Rows', 'Cost1', 'A', 'Q1a', 'Falsey'].forEach((name) =>
      expect(toString(name)).to.equal(`${name}!A1:B2`),
    )

    // as in files that earlier versions wrote
    expect(new Range('2024!A1:B2').sheetName).to.equal('2024')
  })

  it('takes a number for a sheet name, as the streaming writer does', () => {
    expect(new Range(1, 1, 2, 2, 20.26).range).to.equal("'20.26'!A1:B2")
  })

  it('goes through its cells, and ends for rows above 2 ** 53', () => {
    const cellsOf = (address) => {
      const cells = []
      new Range(address).forEachAddress((cell) => {
        cells.push(cell)
        if (cells.length > 9) throw new Error('never ends')
      })
      return cells
    }

    expect(cellsOf('C3:D4')).to.deep.equal(['C3', 'C4', 'D3', 'D4'])
    expect(cellsOf('A99999999999999999999')).to.deep.equal([])
    expect(cellsOf('A9007199254740990:A9007199254740992')).to.deep.equal([
      'A9007199254740990',
      'A9007199254740991',
    ])
  })

  it('detects containment', () => {
    const C3F6 = new Range('C3:F6')

    expect(C3F6.contains('A1')).to.be.false()
    expect(C3F6.contains('B2')).to.be.false()
    expect(C3F6.contains('C2')).to.be.false()
    expect(C3F6.contains('D2')).to.be.false()
    expect(C3F6.contains('E2')).to.be.false()
    expect(C3F6.contains('F2')).to.be.false()
    expect(C3F6.contains('G2')).to.be.false()
    expect(C3F6.contains('H1')).to.be.false()
    expect(C3F6.contains('G3')).to.be.false()
    expect(C3F6.contains('G4')).to.be.false()
    expect(C3F6.contains('G5')).to.be.false()
    expect(C3F6.contains('G6')).to.be.false()
    expect(C3F6.contains('G7')).to.be.false()
    expect(C3F6.contains('H7')).to.be.false()
    expect(C3F6.contains('F7')).to.be.false()
    expect(C3F6.contains('E7')).to.be.false()
    expect(C3F6.contains('D7')).to.be.false()
    expect(C3F6.contains('C7')).to.be.false()
    expect(C3F6.contains('B7')).to.be.false()
    expect(C3F6.contains('A8')).to.be.false()
    expect(C3F6.contains('B6')).to.be.false()
    expect(C3F6.contains('B5')).to.be.false()
    expect(C3F6.contains('B4')).to.be.false()
    expect(C3F6.contains('B3')).to.be.false()

    expect(C3F6.contains('C3')).to.be.true()
    expect(C3F6.contains('D3')).to.be.true()
    expect(C3F6.contains('E3')).to.be.true()
    expect(C3F6.contains('F3')).to.be.true()
    expect(C3F6.contains('F4')).to.be.true()
    expect(C3F6.contains('F5')).to.be.true()
    expect(C3F6.contains('F6')).to.be.true()
    expect(C3F6.contains('E6')).to.be.true()
    expect(C3F6.contains('D6')).to.be.true()
    expect(C3F6.contains('C6')).to.be.true()
    expect(C3F6.contains('C5')).to.be.true()
    expect(C3F6.contains('C4')).to.be.true()
    expect(C3F6.contains('D4')).to.be.true()
    expect(C3F6.contains('E4')).to.be.true()
    expect(C3F6.contains('E5')).to.be.true()
    expect(C3F6.contains('D5')).to.be.true()

    expect(C3F6.contains('$A$1')).to.be.false()
    expect(C3F6.contains('$D$5')).to.be.true()

    expect(C3F6.contains('other!$A$1')).to.be.false()
    expect(C3F6.contains('other!$D$5')).to.be.true()

    const otherC3F6 = new Range('other!C3:F6')
    expect(otherC3F6.contains('$A$1')).to.be.false()
    expect(otherC3F6.contains('$D$5')).to.be.true()
    expect(otherC3F6.contains('other!$A$1')).to.be.false()
    expect(otherC3F6.contains('other!$D$5')).to.be.true()
    expect(otherC3F6.contains('blort!$A$1')).to.be.false()
    expect(otherC3F6.contains('blort!$D$5')).to.be.false()
  })

  it('keeps the sheet name given after two corners', () => {
    expect(new Range('A1', 'B2', 'other').range).to.equal('other!A1:B2')
  })

  it('stays a range if it would bring all ranges over 1,000,000 cells', () => {
    const made = { cells: 0 }
    const staysRange = (range) => new Range(range).staysRange(made)

    expect(staysRange('A1:J10001')).to.be.true()
    for (let i = 0; i < 9; i++) {
      expect(staysRange('A1:J10000')).to.be.false()
    }
    expect(staysRange('A1:A99999')).to.be.false()
    // one cell is left
    expect(staysRange('A1:A2')).to.be.true()
    expect(staysRange('A1:A1')).to.be.false()
    expect(staysRange('A1:A1')).to.be.true()
    expect(made.cells).to.equal(1000000)
  })
})
