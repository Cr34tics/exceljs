const Merges = verquire('xlsx/xform/sheet/merges')

describe('Merges', () => {
  it('has no two that overlap', () => {
    const merges = new Merges()
    // the first one has lost cells, and the second is whole
    merges.add({ master: 'A1', address: 'C3' })
    merges.add({ master: 'B2', address: 'B3' })
    merges.add({ master: 'E1', address: 'E2' })
    expect(merges.mergeCells).to.deep.equal(['B2:B3', 'E1:E2'])
  })

  // the rows with a value in each of these cells, from left to right
  const rowsOf = (...addresses) => {
    const rows = new Map()
    addresses.forEach((address) => {
      const number = parseInt(address.slice(1), 10)
      if (!rows.has(number)) rows.set(number, { number, cells: [] })
      const cells = [...rows.get(number).cells, { address, type: 2, value: 1 }]
      rows.set(number, { number, cells })
    })
    return [...rows.values()]
  }

  ;[
    [['B2'], 'A1:D1'],
    [['C2'], 'A1:B4'],
    [['D3', 'B4'], 'A1:C3'],
    [['B1', 'A4'], 'A1:A3'],
    [['B1', 'A2'], undefined],
    [['A4', 'C1'], 'A1:B3'],
    [['E2', 'A5'], 'A1:D4'],
  ].forEach(([addresses, expected]) => {
    it(`has the largest part without the values in ${addresses}`, () => {
      ;[rowsOf(...addresses), rowsOf(...addresses).reverse()].forEach(
        (rows) => {
          const merges = new Merges(rows)
          // (that has lost its other cells)
          merges.add({ master: 'A1', address: 'D4' })
          expect(merges.mergeCells).to.deep.equal(expected ? [expected] : [])
          // or one that has no cells of its own
          const big = new Merges(rows)
          big.addBig(['A1:D4'])
          expect(big.mergeCells).to.deep.equal(expected ? [expected] : [])
        },
      )
    })
  })
})
