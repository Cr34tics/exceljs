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
      { args: ['"A1"&A1', 'A2', 'A3'], result: '"A1"&A2' },
      { args: ['"a ""A1"" b"&A1', 'A2', 'A3'], result: '"a ""A1"" b"&A2' },
      { args: ["'Q1 it''s Q2'!A1", 'A2', 'A3'], result: "'Q1 it''s Q2'!A2" },
      { args: ['A1-A2-s!A1', 'A2', 'A3'], result: 'A2-A3-s!A2' },
      { args: ['XFD1048576', 'A1', 'B2'], result: 'A1' },
      { args: ['A1', 'B2', 'A1'], result: 'XFD1048576' },
      // names stay, also with a part that looks like a cell
      {
        args: ['FY26.Rate*Rates.FY26*A1', 'A1', 'A2'],
        result: 'FY26.Rate*Rates.FY26*A2',
      },
      { args: ['Mål1+LOG10(A1)', 'A1', 'A2'], result: 'Mål1+LOG10(A2)' },
      // brackets stay, and ' is no quote in them but escapes the next character
      {
        args: ["T[[#Data],[Item '#]]*A1+T[[Item '#]:['[B']A1]]", 'A1', 'A2'],
        result: "T[[#Data],[Item '#]]*A2+T[[Item '#]:['[B']A1]]",
      },
      // whole columns and rows move
      { args: ['SUM(A:$B,$1:2)+A1', 'A1', 'B2'], result: 'SUM(B:$B,$1:3)+B2' },
      // but here Jan and Dec are sheets
      { args: ['SUM(Jan:Dec!A:B)', 'A1', 'B2'], result: 'SUM(Jan:Dec!B:C)' },
      // all rows or columns stay so
      {
        args: ['SUM(A1:A1048576,A$1:XFD$1,1:1048576)', 'A1', 'B2'],
        result: 'SUM(B1:B1048576,A$1:XFD$1,1:1048576)',
      },
      { args: ['SUM(A1:A$1048576)', 'A1', 'A2'], result: 'SUM(A2:A$1048576)' },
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
