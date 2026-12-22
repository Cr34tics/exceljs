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
  {
    title: 'no format code',
    create: () => new NumFmtXform(),
    xml: '<numFmt numFmtId="165"/>',
    parsedModel: { id: 165, formatCode: '' },
    tests: ['parse'],
  },
  ...[
    // the same without a backslash
    ['yyyy\\-mm\\-dd\\ hh\\:mm', 'yyyy-mm-dd hh:mm'],
    ['\\+0;\\(0\\)', '+0;(0)'],
    ['0.--\\)', '0.--)'],
    ['#\\ ?/?', '# ?/?'],
    ['#\\ ?/8\\ &quot;in&quot;', '# ?/8 "in"'],
    ['yyyy\\-mm\\ &quot;0/&quot;', 'yyyy-mm "0/"'],
    ['[$0/-409]yyyy\\-mm', '[$0/-409]yyyy-mm'],
    ['\\0/\\-0', '\\0/-0'],
    ['#\\-?\\ /?', '#-? /?'],
    ['dd\\.mm\\.yyyy', 'dd.mm.yyyy'],
    ['yyyy\\.mm\\.dd', 'yyyy.mm.dd'],
    ['[$-409]dddd\\,\\ mmmm\\ dd\\,\\ yyyy', '[$-409]dddd, mmmm dd, yyyy'],
    ['[$-411]ge\\.m\\.d', '[$-411]ge.m.d'],
    ['[$-411]ggg\\.e\\ aaa\\,\\ d', '[$-411]ggg.e aaa, d'],
    // a date, a percentage, a fraction, an exponent, a decimal point, a
    // thousands separator, a third decimal place and another fraction without it
    ['0.0,,\\M', '0.0,,\\M'],
    ['0\\%', '0\\%'],
    ['00\\/00', '00\\/00'],
    ['e\\-mm', 'e\\-mm'],
    ['0E\\+0', '0E\\+0'],
    ['0\\.0', '0\\.0'],
    ['0_d\\.0', '0_d\\.0'],
    ['0*d\\.0', '0*d\\.0'],
    ['0_\\-', '0_\\-'],
    ['0*\\-', '0*\\-'],
    ['0_&quot;0&quot;\\-&quot;', '0_"0"\\-"'],
    ['?/?_0\\ ', '?/?_0\\ '],
    ['_0/\\-0', '_0/-0'],
    ['h:mm\\ AM/PM\\.', 'h:mm AM/PM\\.'],
    ['0a\\.0', '0a\\.0'],
    ['hh\\.mm\\.ss', 'hh\\.mm\\.ss'],
    ['#\\,0', '#\\,0'],
    ['0.--\\-', '0.--\\-'],
    ['#\\-?/?', '#\\-?/?'],
    ['#\\ \\-\\ ?/?', '#\\ \\-\\ ?/?'],
    ['\\$\\ #\\ ??/??', '\\$\\ # ??/??'],
    // any other character keeps it
    ['\\$#,##0', '\\$#,##0'],
    // a backslash that is text
    ['0\\\\-', '0\\\\-'],
    ['&quot;\\-&quot;0', '"\\-"0'],
    ['0&quot;\\-', '0"\\-'],
    ['?/?&quot;5\\ x&quot;', '?/?"5\\ x"'],
    ['?/?[$5\\ x]', '?/?[$5\\ x]'],
    ['\\0\\ ?/?', '\\0\\ ?/?'],
    ['[$\\-411]0', '[$\\-411]0'],
    ['[$\\-411', '[$\\-411'],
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
