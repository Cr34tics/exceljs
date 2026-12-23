const _ = verquire('utils/under-dash')
const util = require('util')

describe('under-dash', () => {
  it('calls back for each item of an array', () => {
    const items = []
    ;[0, 5, 7, 500, 501, 1048575].forEach((i) => {
      items[i] = i || 'first'
    })
    const placesOf = (...args) => {
      const places = []
      _.eachItem(items, (item, i) => places.push(i) === 0, ...args)
      return places
    }
    expect(placesOf()).to.deep.equal([0, 5, 7, 500, 501, 1048575])
    expect(placesOf(1, 1048575)).to.deep.equal([5, 7, 500, 501, 1048575])
    expect(placesOf(6, 501)).to.deep.equal([7, 500, 501])
    expect(placesOf(502, 1048574)).to.deep.equal([])
    expect(placesOf(5, 5)).to.deep.equal([5])

    // it stops when the callback returns true
    const found = []
    expect(_.eachItem(items, (item) => found.push(item) === 2)).to.be.true()
    expect(found).to.deep.equal(['first', 5])
    expect(_.eachItem(items, () => 'no')).to.be.false()

    // it doesn't read the keys of a long array for a few empty places
    const noKeys = new Proxy(items, {
      ownKeys: () => expect.fail('reads all keys'),
    })
    expect(_.eachItem(noKeys, () => true, 600, 999)).to.be.false()

    // an item that is added next to the current one has its turn
    let n = 0
    _.eachItem(items, (item, i) => {
      n++
      if (i > 0 && i < 510) items[i + 1] = 'new'
    })
    // (the first, those from 5 to 510, and the last)
    expect(n).to.equal(1 + 506 + 1)
  })

  describe('isEqual', () => {
    const values = [
      0,
      1,
      true,
      false,
      'string',
      'foobar',
      'other string',
      [],
      ['array'],
      ['array', 'foobar'],
      ['array2'],
      ['array2', 'foobar'],
      {},
      { object: 1 },
      { object: 2 },
      { object: 1, foobar: 'quux' },
      { object: 2, foobar: 'quux' },
      null,
      undefined,
      () => {},
      () => {},
      Symbol('foo'),
      Symbol('foo'),
      Symbol('bar'),
    ]

    function showVal(o) {
      return util.inspect(o, { compact: true })
    }

    it('works on simple values', () => {
      for (let i = 0; i < values.length; i++) {
        for (let j = 0; j < values.length; j++) {
          const a = values[i]
          const b = values[j]

          const assertion = `${showVal(a)} ${i === j ? '==' : '!='} ${showVal(
            b,
          )}`
          expect(_.isEqual(a, b)).to.equal(i === j, `expected ${assertion}`)
        }
      }
    })

    it('works on objects without a prototype', () => {
      const bare = { __proto__: null, a: 1 }
      expect(_.isEqual({ a: 1 }, bare)).to.be.true()
      expect(_.isEqual({ b: 1 }, bare)).to.be.false()
    })

    it('works on complex arrays', () => {
      for (let i = 0; i < values.length; i++) {
        for (let j = 0; j < values.length; j++) {
          const a = [values[i]]
          const b = [values[j]]

          const assertion = `${showVal(a)} ${i === j ? '==' : '!='} ${showVal(
            b,
          )}`
          expect(_.isEqual(a, b)).to.equal(i === j, `expected ${assertion}`)
        }
      }
    })

    it('works on complex objects', () => {
      for (let i = 0; i < values.length; i++) {
        for (let j = 0; j < values.length; j++) {
          const a = { key: values[i] }
          const b = { key: values[j] }

          const assertion = `${showVal(a)} ${i === j ? '==' : '!='} ${showVal(
            b,
          )}`
          expect(_.isEqual(a, b)).to.equal(i === j, `expected ${assertion}`)
        }
      }
    })
  })
})
