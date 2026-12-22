const testXformHelper = require('../test-xform-helper')

const TableColumnXform = verquire('xlsx/xform/table/table-column-xform')

const expectations = [
  {
    title: 'label',
    create() {
      return new TableColumnXform()
    },
    preparedModel: { id: 1, name: 'Foo', totalsRowLabel: 'Bar' },
    xml: '<tableColumn id="1" name="Foo" totalsRowLabel="Bar" />',
    parsedModel: { name: 'Foo', totalsRowLabel: 'Bar' },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'function',
    create() {
      return new TableColumnXform()
    },
    preparedModel: { id: 1, name: 'Foo', totalsRowFunction: 'Baz' },
    xml: '<tableColumn id="1" name="Foo" totalsRowFunction="Baz" />',
    parsedModel: { name: 'Foo', totalsRowFunction: 'Baz' },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'line break, and text that looks like an escape',
    create() {
      return new TableColumnXform()
    },
    preparedModel: { id: 1, name: 'a\nb', totalsRowLabel: '_x0041_' },
    xml: '<tableColumn id="1" name="a&#10;b" totalsRowLabel="_x005F_x0041_" />',
    parsedModel: { name: 'a\nb', totalsRowLabel: '_x0041_' },
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'line break as Excel writes it',
    create() {
      return new TableColumnXform()
    },
    xml: '<tableColumn id="1" name="a_x000a_b" />',
    parsedModel: { name: 'a\nb' },
    tests: ['parse'],
  },
]

describe('TableColumnXform', () => {
  testXformHelper(expectations)
})
