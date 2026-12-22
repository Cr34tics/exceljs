const testXformHelper = require('../test-xform-helper')

const HyperlinkXform = verquire('xlsx/xform/sheet/hyperlink-xform')

const expectations = [
  {
    title: 'Web Link',
    create() {
      return new HyperlinkXform()
    },
    preparedModel: { address: 'B6', rId: 'rId1' },
    get parsedModel() {
      return this.preparedModel
    },
    xml: '<hyperlink ref="B6" r:id="rId1"/>',
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'Tip of two lines',
    create() {
      return new HyperlinkXform()
    },
    preparedModel: { address: 'B6', rId: 'rId1', tooltip: 'one\ntwo' },
    get parsedModel() {
      return this.preparedModel
    },
    xml: '<hyperlink ref="B6" r:id="rId1" tooltip="one&#10;two"/>',
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'Internal Link',
    create() {
      return new HyperlinkXform()
    },
    preparedModel: { address: 'B6', rId: 'rId1', target: 'sheet1!B2' },
    get parsedModel() {
      return this.preparedModel
    },
    xml: '<hyperlink ref="B6" r:id="rId1" location="sheet1!B2"/>',
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'Internal Link with a #',
    create() {
      return new HyperlinkXform()
    },
    preparedModel: { address: 'B6', rId: 'rId1', target: "#'C# 1'!B2" },
    xml: '<hyperlink ref="B6" r:id="rId1" location="#&apos;C# 1&apos;!B2"/>',
    tests: ['render', 'renderIn'],
  },
  ...['https://x.y/book.xlsx#sheet1!B2', 'book.xlsx#sheet1!B2'].map(
    (target) => ({
      title: `Link to a cell of another workbook: ${target}`,
      create() {
        return new HyperlinkXform()
      },
      preparedModel: { address: 'B6', rId: 'rId1', target },
      xml: '<hyperlink ref="B6" r:id="rId1"/>',
      tests: ['render', 'renderIn'],
    }),
  ),
]

describe('HyperlinkXform', () => {
  testXformHelper(expectations)
})
