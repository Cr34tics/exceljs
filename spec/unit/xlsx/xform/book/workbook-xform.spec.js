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
  it('reads the target of a relationship only once for all its sheets', () => {
    const worksheet = {}
    let reads = 0
    const rel = {
      Id: 'rId1',
      get Target() {
        reads++
        return ' ../xl/worksheets/sheet1.xml'
      },
    }
    new WorkbookXform().reconcile({
      workbookRels: [rel],
      sheets: [1, 2].map((id) => ({ id, name: `S${id}`, rId: 'rId1' })),
      worksheetHash: { 'xl/worksheets/sheet1.xml': worksheet },
      media: [],
    })
    expect(worksheet.name).to.equal('S2')
    expect(reads).to.equal(1)
  })

  it('looks for a missing worksheet only once for all its sheets', () => {
    let lookups = 0
    new WorkbookXform().reconcile({
      workbookRels: [{ Id: 'rId1', Target: 'x' }],
      sheets: [{ rId: 'rId1' }, { rId: 'rId1' }],
      worksheetHash: {
        get 'xl/x'() {
          lookups++
          return undefined
        },
      },
      media: [],
    })
    expect(lookups).to.equal(1)
  })

  it('fails only for a sheet if a relationship has no target', () => {
    const reconcile = (rId) =>
      new WorkbookXform().reconcile({
        workbookRels: [{ Id: 'rId1' }],
        sheets: [{ id: 1, name: 'S', rId }],
        worksheetHash: {},
        media: [],
      })
    expect(() => reconcile('rId1')).to.throw()
    expect(() => reconcile('rId2')).to.not.throw()
  })

  testXformHelper(expectations)

  // localSheetId counts every sheet, also one that isn't a worksheet
  it('gives a sheet after a chartsheet its own print area, titles and tab', () => {
    const first = {}
    const third = {}
    const views = [
      { activeTab: 2, firstSheet: 1 },
      { activeTab: 0, firstSheet: 3 },
      {},
    ]
    new WorkbookXform().reconcile({
      views,
      workbookRels: [
        { Id: 'rId1', Target: 'worksheets/sheet1.xml' },
        { Id: 'rId2', Target: 'chartsheets/sheet1.xml' },
        { Id: 'rId3', Target: 'worksheets/sheet2.xml' },
      ],
      sheets: [
        { id: 1, name: 'First', rId: 'rId1' },
        { id: 2, name: 'Chart', rId: 'rId2' },
        { id: 3, name: 'Third', rId: 'rId3' },
      ],
      worksheetHash: {
        'xl/worksheets/sheet1.xml': first,
        'xl/worksheets/sheet2.xml': third,
      },
      definedNames: [
        {
          name: '_xlnm.Print_Area',
          ranges: ['Third!$A$1:$B$2'],
          localSheetId: 2,
        },
        {
          name: '_xlnm.Print_Titles',
          ranges: ['Third!$1:$2'],
          localSheetId: 2,
        },
      ],
      media: [],
    })
    expect(third.pageSetup).to.deep.equal({
      printArea: 'A1:B2',
      printTitlesRow: '1:2',
    })
    expect(first.pageSetup).to.equal(undefined)
    expect(views).to.deep.equal([
      { activeTab: 1, firstSheet: 1 },
      { activeTab: 0, firstSheet: 1 },
      {},
    ])
  })
})
