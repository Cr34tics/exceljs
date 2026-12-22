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
      // quoted sheet names stay, the reference after them moves
      { args: ["'Q1'!A1", 'A1', 'A2'], result: "'Q1'!A2" },
      {
        args: ["'FY26 Plan'!$A1:B$2", 'A1', 'B2'],
        result: "'FY26 Plan'!$A2:C$2",
      },
      { args: ["'Bob''s Q1'!A1", 'A1', 'A2'], result: "'Bob''s Q1'!A2" },
      // strings stay
      { args: ['IF(A1="B2",1,0)', 'A1', 'A2'], result: 'IF(A2="B2",1,0)' },
      {
        args: ['A1&"say ""B2"""&B2', 'A1', 'A2'],
        result: 'A2&"say ""B2"""&B3',
      },
      { args: [`"it's Q1"&A1&"'"`, 'A1', 'A2'], result: `"it's Q1"&A2&"'"` },
      // brackets stay
      {
        args: ['SUM(Table1[Q1])*A1', 'A1', 'A2'],
        result: 'SUM(Table1[Q1])*A2',
      },
      {
        args: ['Table1[[#Headers],[Q1]]&A1', 'A1', 'A2'],
        result: 'Table1[[#Headers],[Q1]]&A2',
      },
      {
        args: ["Table1['[USD'] Q1]&A1", 'A1', 'A2'],
        result: "Table1['[USD'] Q1]&A2",
      },
      {
        args: ['Table1[5" Q1]&A1&"Q1"', 'A1', 'A2'],
        result: 'Table1[5" Q1]&A2&"Q1"',
      },
      { args: ['[1]Sheet1!A1', 'A1', 'A2'], result: '[1]Sheet1!A2' },
      // a minus is not part of a sheet name
      { args: ['A1-Sheet2!B2', 'A1', 'A2'], result: 'A2-Sheet2!B3' },
    ]
    expectations.forEach(({ args, result }) => {
      it(`${args[0]} from ${args[1]} to ${args[2]}`, () => {
        expect(slideFormula(...args)).to.equal(result)
      })
    })

    // each of these exceeds the timeout if the time grows with the square
    ;['-', '[', "['"].forEach((part) => {
      it(`takes linear time for many ${part}`, () => {
        const formula = part.repeat(100000)
        expect(slideFormula(formula, 'A1', 'A2') === formula).to.be.true()
      })
    })
  })
})
