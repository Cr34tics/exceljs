const testXformHelper = require('../test-xform-helper')

const FontXform = verquire('xlsx/xform/style/font-xform')

const expectations = [
  {
    title: 'green bold',
    create() {
      return new FontXform()
    },
    preparedModel: {
      bold: true,
      size: 14,
      color: { argb: 'FF00FF00' },
      name: 'Calibri',
      family: 2,
      scheme: 'minor',
    },
    xml: '<font><b/><color rgb="FF00FF00"/><family val="2"/><scheme val="minor"/><sz val="14"/><name val="Calibri"/></font>',
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'rPr tag',
    create() {
      return new FontXform({ tagName: 'rPr', fontNameTag: 'rFont' })
    },
    preparedModel: {
      italic: true,
      size: 14,
      color: { argb: 'FF00FF00' },
      name: 'Calibri',
      family: 2,
      scheme: 'minor',
    },
    xml: '<rPr><i/><color rgb="FF00FF00"/><family val="2"/><scheme val="minor"/><sz val="14"/><rFont val="Calibri"/></rPr>',
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'size with a fraction',
    create() {
      return new FontXform()
    },
    preparedModel: { size: 10.5 },
    xml: '<font><sz val="10.5"/></font>',
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'properties switched off',
    create() {
      return new FontXform()
    },
    xml: '<font><b val="0"/><i val="1"/><strike val="false"/></font>',
    parsedModel: { italic: true },
    tests: ['parse'],
  },
]

describe('FontXform', () => {
  testXformHelper(expectations)
})
