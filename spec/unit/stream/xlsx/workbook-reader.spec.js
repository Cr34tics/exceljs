const { Readable } = require('stream')

const WorkbookReader = verquire('stream/xlsx/workbook-reader')
const SharedStringsXform = verquire('xlsx/xform/strings/shared-strings-xform')

const STRINGS = `<sst>
  <si><t>text</t></si>
  <si>
    <r><t>plain</t></r>
    <r><rPr><strike/><color rgb="FFFF0000"/><rFont val="Arial"/><family val="0"/><charset val="1"/></rPr><t>red</t></r>
    <r><rPr><color theme="1"/></rPr><t>theme</t></r>
  </si>
  <si><t>役割</t><rPh sb="0" eb="2"><t>ヤクワリ</t></rPh><phoneticPr fontId="1"/></si>
  <si><t>a_x000D_b</t></si>
  <si/>
  <si><toString/><t>a<x/>b</t></si>
</sst>`

const VALUES = [
  'text',
  {
    richText: [
      { text: 'plain' },
      {
        font: {
          strike: true,
          color: { argb: 'FFFF0000' },
          name: 'Arial',
          family: 0,
          charset: 1,
        },
        text: 'red',
      },
      { font: { color: { theme: 1 } }, text: 'theme' },
    ],
  },
  '役割',
  'a\rb',
  '',
  'ab',
]

// in small chunks, as a tag or a text may be cut anywhere
const part = (xml) => Readable.from(xml.match(/[^]{1,7}/g))

describe('WorkbookReader', () => {
  it('reads the shared strings xlsx.load reads', async () => {
    const reader = new WorkbookReader()
    await reader._parseSharedStrings(part(STRINGS)).next()
    expect(reader.sharedStrings).to.deep.equal(VALUES)

    const { values } = await new SharedStringsXform().parseStream(part(STRINGS))
    expect(values).to.deep.equal(VALUES)
  })

  it('takes nothing outside an <si> for a shared string', async () => {
    const reader = new WorkbookReader()
    const other = '<extLst><ext uri="x"><r><t>no</t></r></ext></extLst>'
    await reader
      ._parseSharedStrings(
        part(`<sst>${other}<si><r><t>a</t></r></si>${other}</sst>`),
      )
      .next()
    expect(reader.sharedStrings).to.deep.equal([{ richText: [{ text: 'a' }] }])
  })

  it('emits them the same', async () => {
    const reader = new WorkbookReader(null, { sharedStrings: 'emit' })
    const emitted = []
    for await (const { value } of reader._parseSharedStrings(part(STRINGS))) {
      emitted.push(value)
    }
    expect(emitted).to.deep.equal(
      VALUES.map((text, index) => ({ index, text })),
    )
  })
  ;['worksheets/sheet1.xml', '/xl/worksheets/sheet1.xml'].forEach((target) => {
    it(`finds the sheet of a worksheet by the target ${target}`, async () => {
      const reader = new WorkbookReader()
      await reader._parseRels(
        // one without a target, and one no sheet uses, mustn't matter
        part(
          `<Relationships><Relationship Id="rId1"/><Relationship Id="rId3" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId2" Target="${target}"/></Relationships>`,
        ),
      )
      await reader._parseWorkbook(
        part(
          '<workbook><sheets><sheet name="Name" sheetId="7" state="hidden" r:id="rId2"/></sheets></workbook>',
        ),
      )
      const { id, name, state } = reader._createWorksheetReader([], '1')
      expect({ id, name, state }).to.deep.equal({
        id: 7,
        name: 'Name',
        state: 'hidden',
      })
      // which stay as the file has them
      expect(reader.workbookRels[2].Target).to.equal(target)
    })
  })
})
