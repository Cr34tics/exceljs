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

    it('finds it in a model that two worksheets have', () => {
      const copy = new DataValidations()
      copy.model = dv.model
      expect(copy.find('B2')).to.equal(big)

      dv.add('B2', other)
      expect(copy.find('B2')).to.equal(other)
      expect(copy.find('B3')).to.equal(big)
    })
  })
})
