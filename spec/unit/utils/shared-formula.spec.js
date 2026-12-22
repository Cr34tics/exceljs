const { slideFormula } = verquire('utils/shared-formula')

describe('shared-formula', () => {
  describe('slideFormula', () => {
    const expectations = [
      { args: ['A1+1', 'A2', 'A3'], result: 'A2+1' },
      { args: ['A1+1', 'A2', 'B2'], result: 'B1+1' },
      { args: ['SUM(A1:A10)', 'A11', 'B11'], result: 'SUM(B1:B10)' },
      { args: ['$A$1+A1', 'A2', 'A3'], result: '$A$1+A2' },
      { args: ['$A$1+A1', 'A2', 'B2'], result: '$A$1+B1' },
      { args: ['$A1+A1', 'A2', 'A3'], result: '$A2+A2' },
      { args: ['$A1+A1', 'A2', 'B2'], result: '$A1+B1' },
      { args: ['A$1+A1', 'A2', 'A3'], result: 'A$1+A2' },
      { args: ['A$1+A1', 'A2', 'B2'], result: 'B$1+B1' },
      { args: ['Q1!A1-A1', 'A2', 'A3'], result: 'Q1!A2-A2' },
      // a sheet name with a dash has quotes, so this dash is a minus
      { args: ['A1-Sheet2!A1', 'A2', 'A3'], result: 'A2-Sheet2!A2' },
    ]
    expectations.forEach(({ args, result }) => {
      it(`${args[0]} from ${args[1]} to ${args[2]}`, () => {
        expect(slideFormula(...args)).to.equal(result)
      })
    })

    // GHSA-pr65-54q8-vhqm: this took time quadratic in the number of dashes
    it('takes a long run of dashes in one pass', () => {
      const dashes = '-'.repeat(100000)
      expect(slideFormula(`${dashes}A1`, 'A2', 'A3')).to.equal(`${dashes}A2`)
    })
  })
})
