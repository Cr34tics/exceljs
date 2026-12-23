const testXformHelper = require('../test-xform-helper')

const DefinedNameXform = verquire('xlsx/xform/book/defined-name-xform')

const expectations = [
  {
    title: 'Defined Names',
    create() {
      return new DefinedNameXform()
    },
    preparedModel: { name: 'foo', ranges: ['bar!$A$1:$C$1'] },
    xml: '<definedName name="foo">bar!$A$1:$C$1</definedName>',
    parsedModel: { name: 'foo', ranges: ['bar!$A$1:$C$1'] },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'Defined Names with spaces and with the sheet twice',
    create() {
      return new DefinedNameXform()
    },
    xml: "<definedName name=\"foo\"> bar!$A$1:bar!$C$1, 'a!b'!$A$1:'a!b'!$C$1,'a:b'!$A$1 </definedName>",
    parsedModel: {
      name: 'foo',
      ranges: ['bar!$A$1:$C$1', "'a!b'!$A$1:$C$1", "'a:b'!$A$1"],
    },
    tests: ['parse'],
  },
  {
    title: 'Print Area',
    create() {
      return new DefinedNameXform()
    },
    preparedModel: {
      name: '_xlnm.Print_Area',
      localSheetId: 0,
      ranges: ['bar!$A$1:$C$10'],
    },
    xml: '<definedName name="_xlnm.Print_Area" localSheetId="0">bar!$A$1:$C$10</definedName>',
    parsedModel: {
      name: '_xlnm.Print_Area',
      localSheetId: 0,
      ranges: ['bar!$A$1:$C$10'],
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'String with something that looks like a range',
    create() {
      return new DefinedNameXform()
    },
    preparedModel: { name: 'foo', ranges: [] },
    xml: '<definedName name="foo">"OFFSET($A$10;0;0;0;1)"</definedName>',
    parsedModel: { name: 'foo', ranges: [] },
    tests: ['parse'],
  },
]

describe('DefinedNameXform', () => {
  testXformHelper(expectations)

  const parse = (text) => {
    const xform = new DefinedNameXform()
    xform.parseOpen({ name: 'definedName', attributes: { name: 'foo' } })
    xform.parseText(text)
    xform.parseClose()
    return xform.model.ranges
  }

  ;[
    ['S!$A$1', ['S!$A$1']],
    ['$A$1', ['$A$1']],
    ['S!$A:$B,S!$1:$2', ['S!$A:$B', 'S!$1:$2']],
    [
      "'a, ''b'''!$A$1, Bl\u00e4tter!$B$2",
      ["'a, ''b'''!$A$1", 'Bl\u00e4tter!$B$2'],
    ],
    ['S!$A$1,S!#REF!', ['S!$A$1']],
    // the sheet can be there twice
    ["'a ''b'!$A$1:'a ''b'!$B$2", ["'a ''b'!$A$1:$B$2"]],
    ['S!$A$1:S!$B$2, S!$A:S!$B', ['S!$A$1:$B$2', 'S!$A:$B']],
    // earlier versions put a $ before each part of a print area or title
    ["'a$$ b'!$$A$1:$ B2", ["'a$$ b'!$A$1:$B2"]],
    ['S!$$A:$$B,S!$$1:$$2', ['S!$A:$B', 'S!$1:$2']],
    ['S!$A:$undefined,S!$1:$2', ['S!$A:$A', 'S!$1:$2']],
    ['S!$a:$b,S!$$a$1:$B2', ['S!$A:$B', 'S!$A$1:$B2']],
    // and didn't double the apostrophe of a sheet name
    ["S!$A$1,'Bob's'!$B$2,T!$C$3", ['S!$A$1', 'T!$C$3']],
    ["'a'b' c'!$A$1,S!$A$1", ['S!$A$1']],
  ].forEach(([text, ranges]) => {
    it(`reads the ranges of ${text}`, () => {
      expect(parse(text)).to.deep.equal(ranges)
    })
  })

  // the end of the print area 'A1:B2&&' in earlier versions, and 'A1:'
  ;['S!$:$undefined', 'S!$A1:$', 'S!', ''].forEach((text) => {
    it(`reads no range of '${text}'`, () => {
      expect(parse(text)).to.deep.equal([])
    })
  })

  ;[
    '0.25',
    '"text"',
    'S!$A$1*2',
    '-S!$A$1',
    'S!$A$1,S!$B$1+1',
    'S!$A$1 S!$A:$A',
    'OFFSET(S!$A$1,0,0,2,1)',
    'S!$A$1:INDEX(S!$A:$A,3)',
    'S!$A$1:T!$B$2',
    'S!$A$1:S!$B$2+1',
  ].forEach((text) => {
    it(`takes ${text} for a formula`, () => {
      expect(parse(text)).to.deep.equal([])
    })
  })
})
