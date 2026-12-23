const DataValidations = verquire('doc/data-validations')
const Range = verquire('doc/range')

describe('DataValidations', () => {
  describe('with a range of more than 100,000 cells', () => {
    const big = { type: 'whole', formulae: [1, 2] }
    const other = { type: 'whole', formulae: [3, 4] }

    let dv
    beforeEach(() => {
      dv = new DataValidations({ 'A1:B1048576': big, C1: other })
    })

    it('finds it for each of its cells', () => {
      expect(dv.find('A1')).to.equal(big)
      expect(dv.find('B1048576')).to.equal(big)
      expect(dv.find('C1')).to.equal(other)
      expect(dv.find('C2')).to.be.undefined()
    })

    it('changes one cell', () => {
      dv.add('B2', other)

      expect(dv.find('B2')).to.equal(other)
      expect(dv.find('A2')).to.equal(big)
      expect(dv.model).to.deep.equal({
        A1: big,
        B1: big,
        A2: big,
        B2: other,
        'A3:B1048576': big,
        C1: other,
      })
    })

    it('does not get a range for each row that loses a cell', () => {
      dv = new DataValidations({ 'A1:J20000': big })
      for (let row = 1; row <= 50; row++) dv.remove(`C${row}`)

      expect(dv.find('C50')).to.be.undefined()
      expect(dv.find('D50')).to.equal(big)
      const ranges = Object.keys(dv.model).filter((key) => key.includes(':'))
      expect(ranges).to.deep.equal(['A51:J20000'])
    })

    it('finds each cell in no time if there are many ranges', () => {
      const model = {}
      for (let row = 1; row <= 40000; row++) {
        model[`A${row}:B${row}`] = { type: 'whole', formulae: [row] }
      }
      dv = new DataValidations(model)

      let found = 0
      for (let row = 1; row <= 40000; row++) {
        if (dv.find(`B${row}`).formulae[0] === row) found++
      }
      expect(found).to.equal(40000)

      for (let row = 1; row <= 10000; row++) {
        dv.add(`A${row}`, other)
        dv.remove(`B${10000 + row}`)
      }
      expect(dv.find('A10000')).to.equal(other)
      expect(dv.find('B10000').formulae).to.deep.equal([10000])
      expect(dv.find('B20000')).to.be.undefined()
    })

    it('changes one cell of a small range', () => {
      dv = new DataValidations({ 'A1:B2': big })
      dv.add('B1', other)

      expect(dv.find('A2')).to.equal(big)
      expect(dv.model).to.deep.equal({ A1: big, B1: other, A2: big, B2: big })
    })

    it('leaves the cells of a later range alone', () => {
      dv = new DataValidations({ 'A1:B5': big, 'B5:D20': other })
      dv.remove('A1')

      expect(dv.find('B4')).to.equal(big)
      expect(dv.find('B5')).to.equal(other)
      dv.remove('B5')
      expect(dv.find('B5')).to.be.undefined()
    })

    it('removes one cell', () => {
      dv.remove('A1')

      expect(dv.find('A1')).to.be.undefined()
      expect(dv.find('B1')).to.equal(big)
      expect(dv.find('A2')).to.equal(big)
    })

    it('keeps the own validation of a cell', () => {
      dv = new DataValidations({ A2: other, 'A1:B1048576': big })
      dv.add('B2', big)

      expect(dv.find('A2')).to.equal(other)
      expect(dv.find('A3')).to.equal(big)
    })

    it('finds the last one if they overlap', () => {
      dv = new DataValidations({ 'A1:B1048576': big, 'A1:C1048576': other })

      expect(dv.find('B9')).to.equal(other)
    })

    it('is not lost where a range had none', () => {
      dv.add('A1:A2', undefined)
      dv.add('A1:A3', other)
      dv.remove('A3')

      expect(dv.find('A1')).to.equal(other)
    })

    it('finds it in a model that two worksheets have', () => {
      const copy = new DataValidations()
      copy.model = dv.model
      expect(copy.find('B2')).to.equal(big)

      dv.add('B2', other)
      expect(copy.find('B2')).to.equal(other)
      expect(copy.find('B3')).to.equal(big)
    })
  })

  it('finds none at what is no address', () => {
    const dv = new DataValidations({ 'A1:B1048576': { type: 'any' } })
    ;['name', 'XFE1', '', undefined, 5].forEach((address) => {
      expect(dv.find(address)).to.be.undefined()
      dv.remove(address)
    })
    expect(dv.find('B2')).to.deep.equal({ type: 'any' })
    expect(() => dv.add('name', {})).to.throw('Out of bounds')
  })

  it('does not add half a range', () => {
    const dataValidations = new DataValidations()
    ;['A1:B', 'A:B5', '1:B5', 'A1:', 'A', '5', '#REF!'].forEach((address) => {
      expect(() => dataValidations.add(address, {})).to.throw('Invalid address')
    })
    expect(dataValidations.model).to.deep.equal({})
  })

  it('adds and removes ranges', () => {
    const first = { type: 'whole', formulae: [1, 2] }
    const second = { type: 'whole', formulae: [3, 4] }
    const dv = new DataValidations()
    expect(dv.find('A2')).to.be.undefined()

    dv.add('A4', second)
    dv.add('$B$4:$A$3', first)
    expect(dv.model).to.deep.equal({ 'A3:B4': first })
    expect(dv.find('A3:B4')).to.equal(first)
    expect(dv.find('A4')).to.equal(first)

    dv.add('b4:c4', second)
    expect(dv.find('B4')).to.equal(second)
    expect(dv.model).to.deep.equal({
      A3: first,
      B3: first,
      A4: first,
      'B4:C4': second,
    })

    dv.add("$D$1 's'!e1:e2,F1", first)
    dv.remove('F1 E1:E2')
    dv.add('C:B', first)
    expect(dv.find('B4')).to.equal(first)
    dv.remove('4:1048576')
    const left = {}
    ;['A3', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'].forEach((cell) => {
      left[cell] = first
    })
    expect(dv.model).to.deep.equal({ ...left, D1: first })

    // there are more keys than cells in the range now
    dv.add('D2 D3 D4 D5', first)
    dv.add('D1:D3', second)
    expect(dv.model).to.deep.equal({
      ...left,
      'D1:D3': second,
      D4: first,
      D5: first,
    })

    // worksheet.dimensions is such an object
    dv.add(new Range('A1:D9'), first)
    expect(dv.model).to.deep.equal({ 'A1:D9': first })
  })
})
