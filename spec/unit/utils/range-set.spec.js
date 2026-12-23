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
  // the last one first
  const expectSame = (set, ranges, size = 110) => {
    expect([...set]).to.have.members(ranges)
    for (let i = 0; i < 300; i++) {
      const row = 1 + random(size)
      const col = 1 + random(size)
      const isAt = (range) => range.containsEx({ row, col })
      expect(set.find({ row, col })).to.equal(ranges.find(isAt))

      const area = new Range(row, col, row + random(30), col + random(3))
      const touching = ranges.filter((range) => range.intersects(area))
      expect(set.touching(area)).to.deep.equal(touching)
    }
  }
  beforeEach(() => {
    seed = 7
  })

  it('finds the ranges at a cell and in an area', () => {
    const set = new RangeSet()
    let ranges = Array.from(Array(40), randomRange)
    ranges.forEach((range) => set.add(range))
    ranges.reverse()
    expectSame(set, ranges)

    ranges.slice(5, 25).forEach((range) => set.delete(range))
    ranges = [...ranges.slice(0, 5), ...ranges.slice(25)]
    expectSame(set, ranges)
  })

  it('puts the parts of a range in its place', () => {
    const [last, middle, first] = ['B2:C9', 'B1:D20', 'A1:Z30'].map(
      (range) => new Range(range),
    )
    const set = new RangeSet([first, middle, last])
    const part = new Range('B5:D20')
    set.replace(middle, [part])

    expectSame(set, [last, part, first], 10)
    set.replace(last, [])
    expectSame(set, [part, first], 10)
  })

  it('takes a range out only if it is there', () => {
    const range = new Range('B2:C9')
    const set = new RangeSet([range])
    expect(set.delete(range)).to.be.true()
    set.add(range)
    expect(set.touching(range)).to.deep.equal([range])
    expect(set.delete(new Range('B2:C9'))).to.be.false()
    expect(set.find({ row: 2, col: 2 })).to.equal(range)
  })

  it('takes no time to take out ranges that overlap', () => {
    const ranges = Array.from(Array(40000), () => new Range('B2:C9'))
    const set = new RangeSet(ranges)
    const [first, ...others] = ranges
    others.forEach((range) => set.replace(range, [new Range('B9:C9')]))
    expect(set.find({ row: 2, col: 2 })).to.equal(first)
    set.touching(new Range('B9')).forEach((range) => set.delete(range))
    expect(set.size).to.equal(0)
  })

  it('makes a copy in which the same range wins', () => {
    const [first, last] = [new Range('B2:C9'), new Range('A1:B9')]
    const set = new RangeSet([first, last])
    const rest = new Range('B3:C9')
    set.replace(first, [rest])
    const copy = set.copy()
    expect(copy.find({ row: 3, col: 2 })).to.equal(last)
    expect(copy.find({ row: 3, col: 3 })).to.equal(rest)

    copy.delete(last)
    expect(copy.find({ row: 3, col: 2 })).to.equal(rest)
    expect(set.find({ row: 3, col: 2 })).to.equal(last)
    expect(new RangeSet([first, last]).copy().size).to.equal(2)
  })

  it('finds nothing after clear()', () => {
    const range = new Range('B2:C9')
    const set = new RangeSet([range])
    expect(set.touching(range)).to.deep.equal([range])
    set.clear()
    set.add(new Range('B20:C29'))
    expect(set.find({ row: 2, col: 2 })).to.be.undefined()
    expect(set.touching(range)).to.deep.equal([])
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
})
