const RangeSet = verquire('utils/range-set')
const Range = verquire('doc/range')

describe('RangeSet', () => {
  let seed
  const random = (max) => {
    seed = (seed * 48271) % 2147483647
    return seed % max
  }
  const randomRange = () => {
    const top = 1 + random(60)
    const left = 1 + random(60)
    return new Range(top, left, top + random(40), left + random(40))
  }
  const expectSame = (find, ranges) => {
    for (let i = 0; i < 300; i++) {
      const cell = { row: 1 + random(110), col: 1 + random(110) }
      const expected = ranges.find((range) => range.containsEx(cell))
      expect(find(cell)).to.equal(expected)
    }
  }
  beforeEach(() => {
    seed = 7
  })

  it('finds the first range that a cell is in', () => {
    const set = new RangeSet()
    let ranges = Array.from(Array(40), randomRange)
    ranges.forEach((range) => set.add(range))
    expectSame((cell) => set.find(cell), ranges)

    ranges.slice(5, 25).forEach((range) => set.delete(range))
    ranges = [...ranges.slice(0, 5), ...ranges.slice(25)]
    expect([...set]).to.deep.equal(ranges)
    expectSame((cell) => set.find(cell), ranges)
  })

  it('finds a range at the edges of a sheet', () => {
    const set = new RangeSet()
    const ranges = ['A1:A1048576', 'B1:XFD1', 'XFD2:XFD1048576', 'B2:C2'].map(
      (range) => new Range(range),
    )
    ranges.forEach((range) => set.add(range))

    const find = (row, col) => ranges.indexOf(set.find({ row, col }))
    expect([find(1, 1), find(1048576, 1)]).to.deep.equal([0, 0])
    expect([find(1, 2), find(1, 16384)]).to.deep.equal([1, 1])
    expect([find(2, 16384), find(1048576, 16384)]).to.deep.equal([2, 2])
    expect([find(2, 3), find(3, 3), find(2, 4)]).to.deep.equal([3, -1, -1])
  })

  it('finds a range in an array that grows', () => {
    const ranges = Array.from(Array(20), randomRange)
    const find = (cell) => RangeSet.findIn(ranges, cell)
    expectSame(find, ranges)
    ranges.unshift(randomRange())
    expectSame(find, ranges)
  })
})
