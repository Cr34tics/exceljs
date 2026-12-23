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
      { args: ['"A1"&A1', 'A2', 'A3'], result: '"A1"&A2' },
      { args: ['"a ""A1"" b"&A1', 'A2', 'A3'], result: '"a ""A1"" b"&A2' },
      { args: ["'Q1 it''s Q2'!A1", 'A2', 'A3'], result: "'Q1 it''s Q2'!A2" },
      { args: ['A1-A2-s!A1', 'A2', 'A3'], result: 'A2-A3-s!A2' },
      { args: ['XFD1048576', 'A1', 'B2', true], result: 'A1' },
      { args: ['A1', 'B2', 'A1', true], result: 'XFD1048576' },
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
      { args: ['a1+$b$1', 'A1', 'A2'], result: 'A2+$B$1' },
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
      // names stay, also with a part that looks like a cell
      { args: ['LOG10(A1)', 'A1', 'A2'], result: 'LOG10(A2)' },
      { args: ['FY26.Rate*A1', 'A1', 'A2'], result: 'FY26.Rate*A2' },
      { args: ['Q1.2026!A1', 'A1', 'A2'], result: 'Q1.2026!A2' },
      { args: ['Mål1*A1', 'A1', 'A2'], result: 'Mål1*A2' },
      { args: ['\\Q1+Q1?+A1', 'A1', 'A2'], result: '\\Q1+Q1?+A2' },
      // operators and all spaces end a name
      {
        args: ['SUM(A1,B1/C1)^D1%>E1<F1', 'A1', 'A2'],
        result: 'SUM(A2,B2/C2)^D2%>E2<F2',
      },
      { args: ['A1\u3000+B1', 'A1', 'A2'], result: 'A2\u3000+B2' },
      // cells go up to XFD and 1048576, beyond them there are only names
      {
        args: [
          'Z999999+ZZ1039999+WZZ1047999+XEZ1048499+XFC1048569+A1048575',
          'A1',
          'B2',
        ],
        result:
          'AA1000000+AAA1040000+XAA1048000+XFA1048500+XFD1048570+B1048576',
      },
      {
        args: ['XFD1048576+XFE1+A1048577', 'B2', 'A1'],
        result: 'XFC1048575+XFE1+A1048577',
      },
      // whole columns and rows move
      { args: ['SUM(A:$B)', 'A1', 'B2'], result: 'SUM(B:$B)' },
      { args: ["SUM('Q1'!$1:2)", 'A1', 'B2'], result: "SUM('Q1'!$1:3)" },
      // but here Jan and Dec are sheets
      { args: ['SUM(Jan:Dec!A:B)', 'A1', 'B2'], result: 'SUM(Jan:Dec!B:C)' },
      // what leaves the sheet is an error, in Excel too
      {
        args: ["'Q1'!XFD1+SUM(C1:XFD1,C:XFD)+A1", 'A1', 'B1'],
        result: "'Q1'!#REF!+SUM(#REF!,#REF!)+B1",
      },
      {
        args: ['A1048576+SUM(A2:A1048576,2:1048576)+A1', 'A1', 'A2'],
        result: '#REF!+SUM(#REF!,#REF!)+A2',
      },
      { args: ['A2+B1+B2+1:2', 'B2', 'A1'], result: '#REF!+#REF!+A1+#REF!' },
      // except the whole sheet, but the end of it can move
      {
        args: ['SUM($1:1048576,a:XFD,A1:XFD1048576)', 'A1', 'B2'],
        result: 'SUM($1:1048576,A:XFD,A1:XFD1048576)',
      },
      {
        args: ['SUM(1:$1048576,A:$XFD,$A1:$XFD$1048576)', 'A1', 'B2'],
        result: 'SUM(2:$1048576,B:$XFD,$A2:$XFD$1048576)',
      },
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

    // each of these exceeds the timeout if the time grows with the square
    ;['-', '[', "['"].forEach((part) => {
      it(`takes linear time for many ${part}`, () => {
        const formula = part.repeat(100000)
        expect(slideFormula(formula, 'A1', 'A2') === formula).to.be.true()
      })
    })
  })
})
