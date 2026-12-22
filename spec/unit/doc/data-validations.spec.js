const DataValidations = verquire('doc/data-validations')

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
        'A1:B1': big,
        A2: big,
        B2: other,
        'A3:B1048576': big,
        C1: other,
      })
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

    it('finds it in a model that two worksheets have', () => {
      const copy = new DataValidations()
      copy.model = dv.model
      expect(copy.find('B2')).to.equal(big)

      dv.add('B2', other)
      expect(copy.find('B2')).to.equal(other)
      expect(copy.find('B3')).to.equal(big)
    })
  })

  it('moves relative formulas with the parts of a range', () => {
    const dv = new DataValidations()
    dv.add('A1:A5', { type: 'custom', formulae: ['B1>$C$1'] })
    dv.remove('A3')

    expect(dv.find('A1').formulae).to.deep.equal(['B1>$C$1'])
    expect(dv.find('A4').formulae).to.deep.equal(['B4>$C$1'])
  })

  it('is not slow with many minus signs', () => {
    const dv = new DataValidations()
    dv.add('A1:A5', { type: 'custom', formulae: [`${'-'.repeat(200000)}B1`] })
    dv.remove('A3')

    expect(dv.find('A4').formulae[0]).to.match(/-B4$/)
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
      'A3:B3': first,
      A4: first,
      'B4:C4': second,
    })

    dv.add("$D$1 's'!e1:e2,F1", first)
    dv.remove('F1 E1:E2')
    dv.add('C:B', first)
    expect(dv.find('B4')).to.equal(first)
    dv.remove('4:1048576')
    expect(dv.model).to.deep.equal({
      A3: first,
      D1: first,
      'B1:C3': first,
    })
  })
})
