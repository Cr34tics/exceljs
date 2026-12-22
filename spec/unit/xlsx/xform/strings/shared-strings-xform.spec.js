const fs = require('fs')

const testXformHelper = require('../test-xform-helper')

const SharedStringsXform = verquire('xlsx/xform/strings/shared-strings-xform')

const expectations = [
  {
    title: 'Shared Strings',
    create() {
      return new SharedStringsXform()
    },
    preparedModel: require('./data/sharedStrings.json'),
    xml: fs.readFileSync(`${__dirname}/data/sharedStrings.xml`).toString(),
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'renderIn', 'parse'],
  },
]

describe('SharedStringsXform', () => {
  testXformHelper(expectations)

  it('ignores an extension list', async () => {
    const xml = '<sst><si><t>a</t></si><extLst><ext uri="x"/></extLst></sst>'
    const model = await new SharedStringsXform().parseStream([xml])
    expect(model.values).to.deep.equal(['a'])
  })
})
