const WorksheetReader = verquire('stream/xlsx/worksheet-reader')

// The values of cells that hold these inline strings, one in each row
async function read(strings, type = 'inlineStr') {
  const rows = strings.map(
    (string, i) =>
      `<row r="${i + 1}"><c r="A${i + 1}" t="${type}"><is>${string}</is></c></row>`,
  )
  const xml = `<worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`
  const reader = new WorksheetReader({
    workbook: {},
    id: 1,
    // in small chunks, as a tag or a text may be cut anywhere
    iterator: xml.match(/[^]{1,7}/g),
    options: { worksheets: 'emit' },
  })
  const values = []
  for await (const row of reader) values.push(row.getCell(1).value)
  return values
}

const PHONETIC =
  '<rPh sb="0" eb="2"><t>ヤクワリ</t></rPh><phoneticPr fontId="1"/>'

describe('WorksheetReader', () => {
  it('reads every run of an inline string', async () => {
    expect(
      await read([
        '<r><t xml:space="preserve">Hello </t></r><r><rPr><b/></rPr><t>world</t></r>',
      ]),
    ).to.deep.equal([
      {
        richText: [{ text: 'Hello ' }, { font: { bold: true }, text: 'world' }],
      },
    ])
  })

  it('reads every text of an inline string', async () => {
    expect(await read(['<t>a</t><t>b</t>'])).to.deep.equal(['ab'])
  })

  it('reads an inline string without its phonetic reading', async () => {
    expect(
      await read([
        `<t>役割</t>${PHONETIC}`,
        `<r><t>役</t></r><r><t>割</t></r>${PHONETIC}`,
      ]),
    ).to.deep.equal(['役割', { richText: [{ text: '役' }, { text: '割' }] }])
  })

  it('ends an inline string at its own end tag', async () => {
    expect(await read(['<rPh><is/></rPh><t>a</t>', '<t>b</t>'])).to.deep.equal([
      'a',
      'b',
    ])
  })

  it('reads the text of an inline string as xlsx.load does', async () => {
    // &lt; as text, and an escape load() decodes in rich text only
    expect(
      await read([
        '<t>&amp;lt;</t>',
        '<t>_x000D_</t>',
        '<r><t>_x000D_</t></r>',
      ]),
    ).to.deep.equal(['&lt;', '_x000D_', { richText: [{ text: '\r' }] }])
  })

  it('reads the text of an <is> in a cell of another type', async () => {
    expect(await read(['<r><t>a</t></r>'], 'str')).to.deep.equal(['a'])
  })
})
