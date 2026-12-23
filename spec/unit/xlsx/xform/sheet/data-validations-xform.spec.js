const testXformHelper = require('../test-xform-helper')

const DataValidationsXform = verquire('xlsx/xform/sheet/data-validations-xform')
const DataValidations = verquire('doc/data-validations')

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
        <dataValidation type="whole" sqref="B2:B1048576">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
        <dataValidation type="whole" sqref="A1">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
      </dataValidations>
    `,
    tests: ['render', 'renderIn', 'parse'],
  },
  {
    title: 'after 1,000,000 cells',
    create: () => new DataValidationsXform({ made: { cells: 1000000 - 2 } }),
    preparedModel: {
      A1: { type: 'whole', operator: 'between', formulae: [5, 10] },
      A2: { type: 'whole', operator: 'between', formulae: [5, 10] },
      'B1:C2': { type: 'whole', operator: 'between', formulae: [5, 10] },
      D1: { type: 'whole', operator: 'between', formulae: [5, 10] },
    },
    get parsedModel() {
      return this.preparedModel
    },
    xml: `
      <dataValidations count="3">
        <dataValidation type="whole" sqref="B1:C2">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
        <dataValidation type="whole" sqref="A1:A2">
          <formula1>5</formula1>
          <formula2>10</formula2>
        </dataValidation>
        <dataValidation type="whole" sqref="D1">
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
      model.C9 = any
      expect(sqrefs(model)).to.deep.equal(['A2:A20', 'B9', 'C9:C10', 'B10'])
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
      for (const formula of [
        'B1',
        'MAY1',
        '$MAY$2020',
        'TODAY()-5',
        'TODAY()+1825',
        'MAX(A1:A5)+2000',
        'n-5',
        'MonthStart-1',
        'May.Total-5',
        'Jan!B5',
        '45000-7',
      ]) {
        // eslint-disable-next-line no-await-in-loop
        expect(await read(type, formula)).to.equal(formula)
      }
    }
    expect(await read('whole', '-5')).to.equal(-5)
    expect(await read('whole', '1.5')).to.equal(1.5)
    expect(await read('decimal', '0.5')).to.equal(0.5)
    expect(await read('date', '43831')).to.deep.equal(new Date('2020-01-01'))
  })

  const custom = (sqref, formula) =>
    `<dataValidation type="custom" sqref="${sqref}"><formula1>${formula}</formula1></dataValidation>`
  const parse = (validations, options) =>
    new DataValidationsXform(options).parseStream([
      `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>`,
    ])
  const read = (...validations) => parse(validations)
  const write = (model) =>
    new DataValidationsXform().toXml(model).match(/<dataValidation .*?n>/g)

  it('keeps the last validation of a cell', async () => {
    const validations = [
      custom('A1:A2', '1'),
      custom('A2:A200001', '2'),
      custom('A3', '1'),
      custom('A5:B6', '3'),
      custom('A6:B200006', '4'),
      custom('A7', '5'),
    ]
    const last = (model) =>
      [1, 2, 3, 5, 6, 7, 8, 9].map(
        (row) => new DataValidations(model).find(`A${row}`)?.formulae[0],
      )
    const model = await read(...validations)

    expect(last(model)).to.deep.equal(['1', '2', '1', '3', '4', '5', '4', '4'])
    expect(write(model)).to.deep.equal(validations)

    // what is left of the first range still comes before the second one
    new DataValidations(model).remove('A9')
    new DataValidations(model).remove('A3:A4')
    const expected = ['1', '2', undefined, '3', '4', '5', '4', undefined]
    expect(last(model)).to.deep.equal(expected)
    expect(last(await read(...write(model)))).to.deep.equal(expected)

    const areas = ['A1:A200000', 'A1:A200001', 'A1:A200000', 'C1:C200000']
    const same = await read(...areas.map((area, i) => custom(area, i)))
    expect(last(same)[0]).to.equal('2')
    // now there are two ranges A1:A200000, and then none
    new DataValidations(same).remove('A200001')
    new DataValidations(same).remove('A2')
    expect(last(same).slice(0, 3)).to.deep.equal(['2', undefined, '2'])
  })

  it('keeps the last validation of a cell after 1,000,000 cells', async () => {
    const validations = [
      custom('A1:A3', '1'),
      custom('A3:B9', '2'),
      custom('A5', '3'),
    ]
    const made = { cells: 1000000 - 3 }
    const model = await parse(validations, { made })

    expect(model).to.have.all.keys('A1', 'A2', 'A3', 'A3:B9', 'A5')
    const last = [2, 3, 4, 5, 6].map(
      (row) => new DataValidations(model).find(`A${row}`).formulae[0],
    )
    expect(last).to.deep.equal(['1', '2', '2', '3', '2'])
    expect(write(model)).to.deep.equal(validations)
  })

  it('keeps the last range of a model if two overlap', async () => {
    const validation = { type: 'custom', formulae: ['1'] }
    const last = { type: 'custom', formulae: ['2'] }
    const model = { 'B1:C200000': validation, 'A5:B9': last }
    const expectLast = async () => {
      const saved = new DataValidations(await read(...write(model)))
      expect(saved.find('B9').formulae).to.deep.equal(['2'])
    }

    await expectLast()
    // what is left of the first one gets new keys
    new DataValidations(model).remove('C1')
    await expectLast()
  })

  it('keeps a cell that has the validation of a changed range', async () => {
    const validation = { type: 'custom', formulae: ['1'] }
    const other = { type: 'custom', formulae: ['2'] }
    const model = { 'A1:A3': validation, A4: validation, 'A4:B9': other }
    const dv = new DataValidations(model)
    dv.remove('A1')
    expect(dv.find('A4')).to.equal(validation)

    const saved = new DataValidations(await read(...write(model)))
    expect(saved.find('A3').formulae).to.deep.equal(['1'])
    expect(saved.find('A4').formulae).to.deep.equal(['1'])
    expect(saved.find('A5').formulae).to.deep.equal(['2'])
  })

  it('joins a cell from a program with those before a large range', async () => {
    const large = custom('F1:F200000', '1')
    const model = await read(custom('A1:A3', 'D1'), large)
    new DataValidations(model).add('A4', model.A3)

    expect(write(model)).to.deep.equal([custom('A1:A4', 'D1'), large])
  })

  it('takes the formulas that a program gives as they read', async () => {
    const model = await read(custom('A2:A3', 'D2'))
    const dv = new DataValidations(model)
    dv.find('A2').formulae = ['E2']
    dv.add('C5:C9', dv.find('A2'))
    dv.remove('C7')
    dv.add('A1', dv.find('A2'))
    model.F9 = dv.find('A2')

    expect(write(model)).to.deep.equal([
      custom('A1', 'E2'),
      custom('A2:A3', 'E2'),
      custom('C5:C6', 'E2'),
      custom('C8:C9', 'E5'),
      custom('F9', 'E2'),
    ])
  })

  it('makes a range longer with a copy of its validation', async () => {
    const copy = ({ ...validation }) => validation
    const model = await read(
      custom('C1:C200000', 'D1'),
      custom('A1:A5', 'D1'),
      custom('B2:B5', '$D$1'),
    )
    const dv = new DataValidations(model)
    dv.add('A6', copy(dv.find('A5')))
    dv.add('B1', copy(dv.find('B2')))
    dv.add('C200001', copy(dv.find('C200000')))
    dv.add('D7', copy(dv.find('C7')))
    dv.add('D9', copy(dv.find('C9')))
    model.D9 = copy(dv.find('A5'))

    expect(write(model)).to.deep.equal([
      custom('C1:C200000', 'D1'),
      custom('A1:A6', 'D1'),
      custom('B1:B5', '$D$1'),
      custom('D7', 'E7'),
      custom('D9', 'D1'),
      custom('C200001', 'D200001'),
    ])
  })

  it('gives a validation back to a cell of the range that a program added', () => {
    const dv = new DataValidations()
    const formulae = ['INDIRECT(A2)']
    dv.add('B2:B9', { type: 'custom', formulae })
    dv.add('B5', dv.find('B4'))
    dv.add('B10', dv.find('B9'))

    expect(write(dv.model)).to.deep.equal([custom('B2:B10', 'INDIRECT(A2)')])
  })

  it('keeps relative formulas', async () => {
    // the formula is for A1, the first cell of both areas together
    const two = await read(custom('C5:C6 A1:B2', 'D1*COUNTIF(A:A,Rates.FY2)'))
    expect(write(two)).to.deep.equal([
      custom('A1:B2', 'D1*COUNTIF(A:A,Rates.FY2)'),
      custom('C5:C6', 'F5*COUNTIF(C:C,Rates.FY2)'),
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

  it('reads each address once, and at most two formulas', async () => {
    // XFE1 is beyond the last column
    const addresses = `A1 ${'XFE1 '.repeat(500000)}A1`
    const xml = custom(addresses, '1').replace(
      /<formula1>.*<\/formula1>/,
      (one) => one.repeat(3),
    )
    expect(await read(xml)).to.deep.equal({
      A1: { type: 'custom', formulae: ['1', '1'] },
    })
  })

  it('is not slow with long formulas', async function () {
    this.timeout(4000)
    const sum = (cell, length) => Array(length).fill(cell).join('+')
    const alternate = Array.from({ length: 200 }, (none, i) => `A${2 * i + 1}`)
    const cells = alternate.join(' ')

    // the formula moves to each cell
    const relative = await read(custom(cells, sum('D1', 2700)))
    expect(write(relative)[199]).to.equal(custom('A399', sum('D399', 2700)))
    // or it is too long for Excel, so it stays as it reads
    const formula = sum('D1', 20000)
    const separate = await read(custom(cells, formula))
    expect(write(separate)[199]).to.equal(custom('A399', formula))

    // each keeps its own cells
    const twins = [
      custom('A1:A2500', sum('D1', 2700)),
      custom('A2501:A5000', sum('D2501', 1600)),
    ]
    expect(write(await read(...twins))).to.deep.equal(twins)

    const others = Array.from({ length: 1000 }, (none, i) =>
      custom(`A${i + 1}`, `${sum('D1', 2500)}+${i}`),
    )
    expect(write(await read(...others))).to.deep.equal(others)
  })

  it('writes the text of a date as a date', () => {
    ;[
      '2020-01-01',
      '2020-01-01T00:00:00Z',
      'Jan 1, 2020 UTC',
      'Jan. 1 20 UTC',
      'Jan-01-2020 UTC',
      'January/1/2020 UTC',
      'Jan1, 2020 UTC',
    ].forEach((date) => {
      const model = { A1: { type: 'date', formulae: [date] } }
      expect(new DataValidationsXform().toXml(model)).to.contain('>43831<')
    })
  })

  it('reads a list of ranges in another format', async () => {
    const model = await new DataValidationsXform().parseStream([
      '<dataValidations><dataValidation sqref=" A1:A2 $C$1 #REF! XFE1 A1:XFE2 "/></dataValidations>',
    ])

    expect(Object.keys(model)).to.deep.equal(['A1', 'A2', 'C1'])
  })
})
