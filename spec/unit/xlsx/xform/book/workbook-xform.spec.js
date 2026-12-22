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
})
