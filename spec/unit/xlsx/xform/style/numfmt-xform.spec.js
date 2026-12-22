const testXformHelper = require('../test-xform-helper')

const NumFmtXform = verquire('xlsx/xform/style/numfmt-xform')

const expectations = [
  {
    title: 'date',
    create: () => new NumFmtXform(),
    preparedModel: { id: 165, formatCode: 'd-mmm-yyyy' },
    xml: '<numFmt numFmtId="165" formatCode="d-mmm-yyyy"/>',
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'thing',
    create: () => new NumFmtXform(),
    preparedModel: { id: 165, formatCode: '[Green]#,##0 ;[Red](#,##0)' },
    xml: '<numFmt numFmtId="165" formatCode="[Green]#,##0 ;[Red](#,##0)"/>',
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  ...[
    // the same without a backslash
    ['yyyy\\-mm\\-dd\\ hh\\:mm', 'yyyy-mm-dd hh:mm'],
    ['\\+0;\\(0\\)', '+0;(0)'],
    // a date, a percentage, a fraction and an exponent without it
    ['0.0,,\\M', '0.0,,\\M'],
    ['0\\%', '0\\%'],
    ['00\\/00', '00\\/00'],
    ['e\\-mm', 'e\\-mm'],
    // a backslash that is text
    ['0\\\\-', '0\\\\-'],
    ['&quot;\\-&quot;0', '"\\-"0'],
    ['[$\\-411]0', '[$\\-411]0'],
  ].map(([xml, formatCode]) => ({
    title: `backslash in ${xml}`,
    create: () => new NumFmtXform(),
    xml: `<numFmt numFmtId="165" formatCode="${xml}"/>`,
    parsedModel: { id: 165, formatCode },
    tests: ['parse'],
  })),
]

describe('NumFmtXform', () => {
  testXformHelper(expectations)
})
