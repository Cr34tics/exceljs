const testXformHelper = require('../test-xform-helper')

const DataValidationsXform = verquire('xlsx/xform/sheet/data-validations-xform')

const expectations = [
  {
    title: 'list type',
    create: () => new DataValidationsXform(),
    preparedModel: {
      E1: {
        type: 'list',
        allowBlank: true,
        showInputMessage: true,
        showErrorMessage: true,
        formulae: ['Ducks'],
      },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="E1">
          <formula1>Ducks</formula1>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'whole type',
    create: () => new DataValidationsXform(),
    preparedModel: {
      A1: {
        type: 'whole',
        operator: 'between',
        allowBlank: true,
        showInputMessage: true,
        showErrorMessage: true,
        formulae: [5, 10],
      },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="whole" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="A1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'decimal type',
    create: () => new DataValidationsXform(),
    preparedModel: {
      A1: {
        type: 'decimal',
        operator: 'notBetween',
        allowBlank: true,
        showInputMessage: true,
        showErrorMessage: true,
        formulae: [5, 10],
      },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="decimal" operator="notBetween" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="A1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'custom type',
    create: () => new DataValidationsXform(),
    preparedModel: {
      A1: {
        type: 'custom',
        allowBlank: true,
        showInputMessage: true,
        showErrorMessage: true,
        formulae: ['OR(C21=5,C21=7)'],
      },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="custom" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="A1">
          <formula1>OR(C21=5,C21=7)</formula1>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'parse open office',
    create: () => new DataValidationsXform(),
    xml: `
      <dataValidations count="1">
        <dataValidation type="whole" allowBlank="true" showInputMessage="false" sqref="A1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    parsedModel: {
      A1: {
        type: 'whole',
        operator: 'between',
        allowBlank: true,
        showInputMessage: false,
        formulae: [5, 10],
      },
    },
    tests: ['parse'],
  },
  {
    title: 'optimised',
    create: () => new DataValidationsXform(),
    preparedModel: {
      A1: { type: 'whole', operator: 'between', formulae: [5, 10] },
      A2: { type: 'whole', operator: 'between', formulae: [5, 10] },
      B1: { type: 'whole', operator: 'between', formulae: [5, 10] },
      B2: { type: 'whole', operator: 'between', formulae: [5, 10] },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="whole" sqref="A1:B2">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'parse'],
  },
  {
    title: 'more than 100,000 cells',
    create: () => new DataValidationsXform(),
    preparedModel: {
      A1: { type: 'whole', operator: 'between', formulae: [5, 10] },
      'B2:B1048576': { type: 'whole', operator: 'between', formulae: [5, 10] },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="2">
        <dataValidation type="whole" sqref="A1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
        <dataValidation type="whole" sqref="B2:B1048576">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'last column',
    create: () => new DataValidationsXform(),
    preparedModel: {
      XFC1: { type: 'whole', operator: 'between', formulae: [5, 10] },
      XFD1: { type: 'whole', operator: 'between', formulae: [5, 10] },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="1">
        <dataValidation type="whole" sqref="XFC1:XFD1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
]

describe('DataValidationsXform', () => {
  testXformHelper(expectations)

  describe('writes', () => {
    const any = { type: 'any' }
    const sqrefs = (model) =>
      new DataValidationsXform().toXml(model).match(/(?<=sqref=")[^"]*/g)

    it('each cell once', () => {
      const model = {}
      for (let row = 2; row <= 20; row++) {
        model[`A${row}`] = any
      }
      expect(sqrefs(model)).to.deep.equal(['A2:A20'])

      model.B10 = any
      model.C10 = any
      model.B9 = { type: 'custom' }
      expect(sqrefs(model)).to.deep.equal(['A2:A20', 'B9', 'B10:C10'])
    })

    it('different dates', () => {
      const before = (year) => ({
        type: 'date',
        operator: 'lessThan',
        formulae: [new Date(Date.UTC(year, 0, 1))],
      })
      const model = { A1: before(2020), A2: before(2021), A3: before(2021) }
      expect(sqrefs(model)).to.deep.equal(['A1', 'A2:A3'])
    })

    it('no removed validation', () => {
      expect(sqrefs({ A1: undefined, A2: any })).to.deep.equal(['A2'])
      expect(sqrefs({ A1: undefined })).to.be.null()
    })
  })

  it('keeps formulas', async () => {
    const read = async (type, formula) => {
      const xml = `<dataValidations><dataValidation type="${type}" sqref="A1"><formula1>${formula}</formula1></dataValidation></dataValidations>`
      const model = await new DataValidationsXform().parseStream([xml])
      expect(new DataValidationsXform().toXml(model)).to.contain(
        `<formula1>${formula}</formula1>`,
      )
      return model.A1.formulae[0]
    }

    for (const type of ['whole', 'decimal', 'textLength', 'date']) {
      for (const formula of ['B1', 'MAY1', '$MAY$2020', 'TODAY()-5', 'n-5']) {
        // eslint-disable-next-line no-await-in-loop
        expect(await read(type, formula)).to.equal(formula)
      }
    }
    expect(await read('whole', '-5')).to.equal(-5)
    expect(await read('decimal', '0.5')).to.equal(0.5)
    expect(await read('date', '43831')).to.deep.equal(new Date('2020-01-01'))
  })

  it('keeps relative formulas', async () => {
    const custom = (sqref, formula) =>
      `<dataValidation type="custom" sqref="${sqref}"><formula1>${formula}</formula1></dataValidation>`
    const read = (...validations) =>
      new DataValidationsXform().parseStream([
        `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>`,
      ])
    const write = (model) =>
      new DataValidationsXform().toXml(model).match(/<dataValidation .*?n>/g)

    // the formula is for A1, the first cell of both areas together
    const two = await read(custom('C5:C6 A1:B2', 'D1'))
    expect(write(two)).to.deep.equal([
      custom('A1:B2', 'D1'),
      custom('C5:C6', 'F5'),
    ])

    const one = await read(custom('A1:A5', 'D1'))
    delete one.A3
    expect(write(one)).to.deep.equal([
      custom('A1:A2', 'D1'),
      custom('A4:A5', 'D4'),
    ])

    // the same text is another formula in A3
    const other = [custom('A1:A2', 'D1'), custom('A3', 'D1')]
    expect(write(await read(...other))).to.deep.equal(other)
    const same = await read(custom('A1:A2', 'D1'), custom('A3', 'D3'))
    expect(write(same)).to.deep.equal([custom('A1:A3', 'D1')])
  })

  it('writes the text of a date as a date', () => {
    ;['2020-01-01', '2020-01-01T00:00:00Z', 'Jan 1, 2020 UTC'].forEach(
      (date) => {
        const model = { A1: { type: 'date', formulae: [date] } }
        expect(new DataValidationsXform().toXml(model)).to.contain('>43831<')
      },
    )
  })

  it('reads a list of ranges in another format', async () => {
    const model = await new DataValidationsXform().parseStream([
      '<dataValidations><dataValidation sqref=" A1:A2 $C$1 #REF! "/></dataValidations>',
    ])

    expect(Object.keys(model)).to.deep.equal(['A1', 'A2', 'C1'])
  })
})
