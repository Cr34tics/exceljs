const HiddenMap = verquire('utils/hidden-map')

describe('HiddenMap', () => {
  it('finds a value by the object or a proxy of it', () => {
    const map = new HiddenMap()
    const obj = { a: 1 }
    const proxy = new Proxy(obj, {})
    expect(map.has(proxy)).to.be.false()
    map.set(obj, 'x')
    expect([map.get(obj), map.get(proxy)]).to.deep.equal(['x', 'x'])
    map.set(proxy, 'y')
    expect([map.get(obj), map.has(proxy)]).to.deep.equal(['y', true])
  })

  it('does not show it, and copies have none', () => {
    const map = new HiddenMap()
    const obj = { a: 1 }
    map.set(obj, 'x')
    expect(obj).to.deep.equal({ a: 1 })
    expect(JSON.stringify(obj)).to.equal('{"a":1}')
    expect(map.get({ ...obj })).to.be.undefined()
    expect(map.get(Object.create(obj))).to.be.undefined()
    expect(new HiddenMap().get(obj)).to.be.undefined()
  })

  it('takes a frozen object', () => {
    const map = new HiddenMap()
    const obj = { a: 1 }
    map.set(obj, 'x')
    Object.freeze(obj)
    expect(map.get(obj)).to.equal('x')
    map.set(obj, 'y')
    expect(map.get(obj)).to.equal('y')
  })

  it('has nothing for no object', () => {
    expect(new HiddenMap().has(undefined)).to.be.false()
  })
})
