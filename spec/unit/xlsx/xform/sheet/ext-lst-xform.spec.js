const ExtLstXform = verquire('xlsx/xform/sheet/ext-lst-xform')

describe('ExtLstXform', () => {
  const read = (xml) =>
    new ExtLstXform().parseStream([`<extLst><ext>${xml}</ext></extLst>`])

  it('is not slow with many formulas in a rule', async () => {
    const formulas = '<xm:f>1</xm:f>'.repeat(40000)
    const model = await read(`
      <x14:conditionalFormattings>
        <x14:conditionalFormatting>
          <x14:cfRule type="expression" id="a">${formulas}</x14:cfRule>
          <xm:sqref>A1</xm:sqref>
        </x14:conditionalFormatting>
      </x14:conditionalFormattings>
    `)
    const [{ rules }] = model['x14:conditionalFormattings']
    expect(rules[0].formulae).to.have.length(40000)
  })

  it('is not slow with many elements in a validation', async () => {
    const formula = '<xm:f>1</xm:f>'.repeat(150000)
    const model = await read(`
      <x14:dataValidations>
        <x14:dataValidation type="custom">
          <x14:formula1>
            ${formula}
          </x14:formula1>
          <xm:sqref>A1</xm:sqref>
        </x14:dataValidation>
      </x14:dataValidations>
    `)
    const { formulae } = model['x14:dataValidations'].A1
    expect(formulae).to.deep.equal(['1'.repeat(150000)])
  })
})
