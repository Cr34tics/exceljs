const fs = require('fs')

const testXformHelper = require('../test-xform-helper')

const StylesXform = verquire('xlsx/xform/style/styles-xform')
const XmlStream = verquire('utils/xml-stream')

const expectations = [
  {
    title: 'Styles with fonts',
    create() {
      return new StylesXform()
    },
    preparedModel: require('./data/styles.1.1.json'),
    xml: fs.readFileSync(`${__dirname}/data/styles.1.2.xml`).toString(),
    get parsedModel() {
      const model = structuredClone(this.preparedModel)
      // the defaults, which the file leaves out
      Object.assign(model.fills[2], { gradient: 'angle', degree: 0 })
      return model
    },
    tests: ['render', 'renderIn', 'parse'],
  },
]

describe('StylesXform', () => {
  testXformHelper(expectations)

  describe('As StyleManager', () => {
    // (in a streaming writer, each cell can have an object of its own for the style of
    // its column, and a text of each would double the memory)
    it('notices a style that changes, and keeps no text of others', () => {
      const styles = new StylesXform(true)
      const { stringify } = JSON
      let nTexts = 0
      JSON.stringify = (...args) => {
        nTexts++
        return stringify(...args)
      }
      const ids = []
      try {
        for (let row = 0; row < 10; row++) {
          styles.startRow()
          ids.push(styles.addStyleModel({ font: { bold: true } }))
        }
        expect(nTexts).to.equal(0)
        const used = { font: { bold: true } }
        ;[true, true, true, false, false, false, true].forEach((bold) => {
          used.font.bold = bold
          styles.startRow()
          ids.push(styles.addStyleModel(used), styles.addStyleModel(used))
        })
      } finally {
        JSON.stringify = stringify
      }
      const [first] = ids
      const other = first + 1
      expect(ids).to.deep.equal([
        ...new Array(16).fill(first),
        ...new Array(6).fill(other),
        ...[first, first],
      ])
    })

    it('Renders empty model', () => {
      const stylesXform = new StylesXform(true)
      const expectedXml = fs
        .readFileSync(`${__dirname}/data/styles.2.2.xml`)
        .toString()

      const xmlStream = new XmlStream()
      stylesXform.render(xmlStream)

      expect(xmlStream.xml).xml.to.equal(expectedXml)
    })
  })
})
