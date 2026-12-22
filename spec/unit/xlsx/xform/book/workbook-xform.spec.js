const fs = require('fs')

const testXformHelper = require('../test-xform-helper')

const WorkbookXform = verquire('xlsx/xform/book/workbook-xform')

const expectations = [
  {
    title: 'book.1',
    create() {
      return new WorkbookXform()
    },
    preparedModel: require('./data/book.1.1.json'),
    xml: fs
      .readFileSync(`${__dirname}/data/book.1.2.xml`)
      .toString()
      .replace(/\r\n/g, '\n'),
    parsedModel: require('./data/book.1.3.json'),
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'book.2 - no properties',
    create() {
      return new WorkbookXform()
    },
    xml: fs
      .readFileSync(`${__dirname}/data/book.2.2.xml`)
      .toString()
      .replace(/\r\n/g, '\n'),
    parsedModel: require('./data/book.2.3.json'),
    tests: ['parse'],
  },
  {
    // GHSA-mj37-5928-xq9x
    title: 'book.3 - quote in a sheet name',
    create() {
      return new WorkbookXform()
    },
    initialModel: {
      worksheets: [
        {
          name: "Rock 'n' roll",
          pageSetup: {
            printArea: 'A1:B2',
            printTitlesColumn: 'A:B',
            printTitlesRow: '1:2',
          },
        },
      ],
      definedNames: [],
    },
    get preparedModel() {
      return {
        ...this.initialModel,
        sheets: this.initialModel.worksheets,
        definedNames: [
          {
            name: '_xlnm.Print_Area',
            ranges: ["'Rock ''n'' roll'!$A$1:$B$2"],
            localSheetId: 0,
          },
          {
            name: '_xlnm.Print_Titles',
            ranges: ["'Rock ''n'' roll'!$A:$B", "'Rock ''n'' roll'!$1:$2"],
            localSheetId: 0,
          },
        ],
      }
    },
    tests: ['prepare'],
  },
]

describe('WorkbookXform', () => {
  testXformHelper(expectations)
})
