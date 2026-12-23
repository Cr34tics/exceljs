const testXformHelper = require('../test-xform-helper')

const BooleanXform = verquire('xlsx/xform/simple/boolean-xform')

const expectations = [
  {
    title: 'true',
    create() {
      return new BooleanXform({ tag: 'boolean', attr: 'val' })
    },
    preparedModel: true,
    get parsedModel() {
      return this.preparedModel
    },
    xml: '<boolean/>',
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'false',
    create() {
      return new BooleanXform({ tag: 'boolean', attr: 'val' })
    },
    preparedModel: false,
    xml: '',
    tests: ['render', 'renderIn'],
  },
  ...['0', 'false'].map((value) => ({
    title: `val="${value}"`,
    create() {
      return new BooleanXform({ tag: 'boolean', attr: 'val' })
    },
    xml: `<boolean val="${value}"/>`,
    parsedModel: false,
    tests: ['parse'],
  })),
  {
    title: 'val="1"',
    create() {
      return new BooleanXform({ tag: 'boolean', attr: 'val' })
    },
    xml: '<boolean val="1"/>',
    parsedModel: true,
    tests: ['parse'],
  },
  {
    title: 'undefined',
    create() {
      return new BooleanXform({ tag: 'boolean', attr: 'val' })
    },
    preparedModel: undefined,
    xml: '',
    tests: ['render', 'renderIn'],
  },
]

describe('BooleanXform', () => {
  testXformHelper(expectations)
})
