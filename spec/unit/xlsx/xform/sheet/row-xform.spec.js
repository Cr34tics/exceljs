const testXformHelper = require('../test-xform-helper')

const RowXform = verquire('xlsx/xform/sheet/row-xform')
const SharedStringsXform = verquire('xlsx/xform/strings/shared-strings-xform')
const Enums = verquire('doc/enums')

const fakeStyles = {
  addStyleModel(style) {
    return style && JSON.stringify(style) !== '{}' ? 1 : 0
  },
  getStyleModel(styleId) {
    return styleId ? { numFmt: '#' } : undefined
  },
}

const fakeHyperlinkMap = {
  getHyperlink() {},
}

const expectations = [
  {
    title: 'Plain',
    create: () => new RowXform(),
    initialModel: {
      number: 1,
      min: 1,
      max: 1,
      style: {},
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
    },
    get preparedModel() {
      return this.initialModel
    },
    xml: '<row r="1" spans="1:1" x14ac:dyDescent="0.25"><c r="A1"><v>5</v></c></row>',
    parsedModel: {
      number: 1,
      min: 1,
      max: 1,
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
    },
    reconciledModel: {
      number: 1,
      min: 1,
      max: 1,
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
      style: {},
    },
    tests: ['prepare', 'render', 'renderIn', 'parse', 'reconcile'],
    options: {
      sharedStrings: new SharedStringsXform(),
      styles: fakeStyles,
      hyperlinkMap: fakeHyperlinkMap,
    },
  },
  {
    title: 'No spans',
    create: () => new RowXform(),
    initialModel: {
      number: 1,
      style: {},
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
    },
    get preparedModel() {
      return this.initialModel
    },
    xml: '<row r="1" x14ac:dyDescent="0.25"><c r="A1"><v>5</v></c></row>',
    parsedModel: {
      number: 1,
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
    },
    reconciledModel: {
      number: 1,
      cells: [{ address: 'A1', type: Enums.ValueType.Number, value: 5 }],
      style: {},
    },
    tests: ['prepare', 'render', 'renderIn', 'parse', 'reconcile'],
    options: {
      sharedStrings: new SharedStringsXform(),
      styles: fakeStyles,
      hyperlinkMap: fakeHyperlinkMap,
    },
  },
  {
    title: 'Styled',
    create: () => new RowXform(),
    initialModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
    },
    preparedModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      styleId: 1,
    },
    xml: '<row r="2" spans="1:1" s="1" customFormat="1" x14ac:dyDescent="0.25"><c r="A2"><v>5</v></c></row>',
    parsedModel: {
      number: 2,
      min: 1,
      max: 1,
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      styleId: 1,
    },
    reconciledModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
    },
    tests: ['prepare', 'render', 'renderIn', 'parse', 'reconcile'],
    options: {
      sharedStrings: new SharedStringsXform(),
      styles: fakeStyles,
      hyperlinkMap: fakeHyperlinkMap,
    },
  },
  {
    title: 'Outline',
    create: () => new RowXform(),
    initialModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      outlineLevel: 1,
      collapsed: true,
    },
    preparedModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      outlineLevel: 1,
      styleId: 1,
      collapsed: true,
    },
    xml: '<row r="2" spans="1:1" s="1" customFormat="1" outlineLevel="1" collapsed="1" x14ac:dyDescent="0.25"><c r="A2"><v>5</v></c></row>',
    parsedModel: {
      number: 2,
      min: 1,
      max: 1,
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      outlineLevel: 1,
      collapsed: true,
      styleId: 1,
    },
    reconciledModel: {
      number: 2,
      min: 1,
      max: 1,
      style: { numFmt: '#' },
      cells: [{ address: 'A2', type: Enums.ValueType.Number, value: 5 }],
      outlineLevel: 1,
      collapsed: true,
    },
    tests: ['prepare', 'render', 'renderIn', 'parse', 'reconcile'],
    options: {
      sharedStrings: new SharedStringsXform(),
      styles: fakeStyles,
      hyperlinkMap: fakeHyperlinkMap,
    },
  },
]

describe('RowXform', () => {
  testXformHelper(expectations)

  it('counts on for rows and cells without a reference', () => {
    const xform = new RowXform()
    const addresses = [{}, { r: '5' }, {}].map((attributes) => {
      xform.parseOpen({ name: 'row', attributes })
      ;[{}, { r: `D${xform.model.number}` }, {}].forEach((cell) => {
        xform.parseOpen({ name: 'c', attributes: cell })
        xform.parseClose('c')
      })
      return xform.model.cells.map((cell) => cell.address).join()
    })

    expect(addresses).to.deep.equal(['A1,D1,E1', 'A5,D5,E5', 'A6,D6,E6'])
  })

  it('takes the number of a row from its cells', () => {
    const xform = new RowXform()
    const numbers = ['A1', 'B4', undefined].map((r) => {
      xform.parseOpen({ name: 'row', attributes: {} })
      xform.parseOpen({ name: 'c', attributes: { r } })
      xform.parseClose('c')
      return xform.model.number
    })

    expect(numbers).to.deep.equal([1, 4, 5])
  })
})
